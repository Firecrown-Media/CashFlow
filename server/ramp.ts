const RAMP_BASE_URL = "https://api.ramp.com/developer/v1";

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getRampAccessToken(): Promise<string> {
  const clientId = process.env.RAMP_CLIENT_ID;
  const clientSecret = process.env.RAMP_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Ramp credentials are not configured (RAMP_CLIENT_ID / RAMP_CLIENT_SECRET).");
  }

  if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) {
    return cachedToken.token;
  }

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "bills:read entities:read",
  });

  const res = await fetch(`${RAMP_BASE_URL}/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Ramp token request failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return data.access_token;
}

export interface RampBill {
  id: string;
  invoiceNumber: string;
  vendorName: string;
  invoiceDate: Date;
  dueDate: Date;
  amount: number;
  paymentStatus: string;
  // Ramp entity id owning this bill (null if Ramp doesn't report one)
  rampEntityId: string | null;
}

export interface RampEntity {
  id: string;
  name: string;
}

// Fetch the list of business entities configured in Ramp (used to seed and
// name the app's entities table).
export async function fetchRampEntities(): Promise<RampEntity[]> {
  const token = await getRampAccessToken();
  const out: RampEntity[] = [];
  let url: string | null = `${RAMP_BASE_URL}/entities?page_size=100`;
  let pages = 0;
  while (url && pages < 10) {
    pages += 1;
    const res: Response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Ramp entities request failed (${res.status}): ${text}`);
    }
    const json = (await res.json()) as { data?: any[]; page?: { next?: string | null } };
    for (const e of json.data ?? []) {
      const id = pickString(e?.id);
      const name = pickString(e?.entity_name, e?.name, e?.business_name);
      if (id && name) out.push({ id, name });
    }
    url = json.page?.next ?? null;
  }
  return out;
}

function pickString(...values: any[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function extractVendorName(bill: any): string {
  return pickString(
    bill?.vendor?.remote_name,
    bill?.vendor?.business_name,
    bill?.vendor?.name,
    bill?.vendor?.company_name,
    bill?.vendor_name,
    bill?.vendor_remittance_account?.vendor_name,
    bill?.vendor_contact?.business_name,
    bill?.vendor_contact?.name,
    bill?.payee?.name,
  );
}

// Convert a Ramp money object ({ amount, minor_unit_conversion_rate }) or a
// plain number into a dollar value.
function moneyValue(a: any): number | null {
  if (typeof a === "number") return a;
  if (a && typeof a.amount === "number") {
    const divisor = typeof a.minor_unit_conversion_rate === "number" && a.minor_unit_conversion_rate > 0
      ? a.minor_unit_conversion_rate
      : 100;
    return a.amount / divisor;
  }
  return null;
}

function extractAmount(bill: any): number | null {
  const a = moneyValue(bill?.amount);
  if (a != null) return a;
  if (typeof bill?.total_amount === "number") return bill.total_amount / 100;
  return null;
}

// Sum any vendor credits / payments already applied against this bill. Ramp's
// `amount` is the gross invoice total; `applied_vendor_credits` holds amounts
// that have been applied against it, so the outstanding balance owed is
// `amount - applied credits`.
function extractAppliedCredits(bill: any): number {
  const credits = bill?.applied_vendor_credits;
  if (!Array.isArray(credits)) return 0;
  let total = 0;
  for (const c of credits) {
    const v = moneyValue(c?.amount ?? c);
    if (v != null && !isNaN(v)) total += Math.abs(v);
  }
  return total;
}

// Sum payments that have ACTUALLY been applied to this bill (reducing the
// balance owed), as opposed to payouts Ramp has merely SCHEDULED but not yet
// released. Ramp exposes payments separately from `applied_vendor_credits`: a
// `payment` object (or a `payments` array) whose `amount` is a money object.
//
// Distinguishing applied vs scheduled matters a lot: almost every OPEN bill
// carries a scheduled full ACH payout awaiting release, and counting those as
// "applied" would zero out essentially the entire AP. We use two signals:
//   1. The bill is still OPEN, so a payment covering the WHOLE remaining
//      balance must be a scheduled payout, not a settled one (a settled
//      payment would flip the bill to PAID) -> ignore full payments.
//   2. A payment still awaiting approval/release (approval_status PENDING or
//      APPROVED) is scheduled, not applied -> ignore it.
// Recorded partial payments (e.g. a manually-entered partial payment, which has
// no pending approval) survive both checks and correctly reduce the balance.
function extractAppliedPayments(bill: any, remainingGross: number): number {
  let applied = 0;   // settled payments recorded against the bill
  let initiated = 0; // released payouts whose payment date has arrived (funds pulled)
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  const seenIds = new Set<string>(); // `payment` and `payments` repeat the same payment object
  const collect = (p: any) => {
    if (!p) return;
    if (Array.isArray(p)) { p.forEach(collect); return; }
    const amt = moneyValue(p?.amount ?? p);
    if (amt == null || isNaN(amt)) return;
    const pid = pickString(p?.id);
    if (pid) {
      if (seenIds.has(pid)) return;
      seenIds.add(pid);
    }
    const status = pickString(p?.details?.approval_status, p?.approval_status, p?.status).toUpperCase();
    const payDate = parseDate(p?.effective_date ?? p?.payment_date);
    // An APPROVED payout whose payment date has arrived has been RELEASED —
    // the ACH has pulled from the bank even though Ramp still shows the bill
    // as OPEN until it settles. Count it as applied (real incident: invoice
    // paid 8/3 kept showing as a full AP outflow while OPEN).
    const released = payDate != null && payDate.getTime() <= endOfToday.getTime();
    if (status === "PENDING") return; // still awaiting approval — never applied
    if (status === "APPROVED" && !released) return; // future-scheduled payout
    if (status === "APPROVED") initiated += Math.abs(amt);
    else applied += Math.abs(amt);
  };
  collect(bill?.payment);
  collect(bill?.payments);
  // A settled-looking payment covering the whole remaining balance on a
  // still-OPEN bill (with no released payout date) is a scheduled full payout,
  // not an applied payment -> don't subtract it. Released payouts are exempt.
  if (applied >= remainingGross - 0.005) applied = 0;
  return applied + initiated;
}

function parseDate(input: any): Date | null {
  if (!input) return null;
  const d = new Date(input);
  return isNaN(d.getTime()) ? null : d;
}

// Only fetch unpaid bills that belong in an AP / cash forecast. Filtering by
// payment_status server-side keeps us from downloading the entire (mostly PAID)
// bill history, which made the sync run for minutes and time out.
// Ramp's bills API only accepts a specific set of payment_status enum values.
// "OPEN" (approved, awaiting payment) is the one we care about for AP / cash
// forecasting and is confirmed valid. We also attempt "DRAFT", but any status
// the API rejects as an invalid enum is skipped gracefully (see below) so one
// bad value can never break the whole sync.
const OPEN_PAYMENT_STATUSES = ["OPEN", "DRAFT"] as const;
// Safety cap so a misbehaving cursor can never loop forever.
const MAX_PAGES_PER_STATUS = 50;

export async function fetchRampBills(): Promise<{ bills: RampBill[]; skipped: number; rawCount: number; skipReasons: Record<string, number>; sampleBill: any }> {
  const token = await getRampAccessToken();
  const billsById = new Map<string, RampBill>();
  let skipped = 0;
  let rawCount = 0;
  const skipReasons: Record<string, number> = {};
  let sampleBill: any = null;

  for (const paymentStatus of OPEN_PAYMENT_STATUSES) {
    let url: string | null = `${RAMP_BASE_URL}/bills?page_size=100&payment_status=${paymentStatus}`;
    let pageCount = 0;

    while (url && pageCount < MAX_PAGES_PER_STATUS) {
      pageCount += 1;
      console.log(`[ramp] fetching ${paymentStatus} page ${pageCount}: ${url}`);
      const res: Response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      });

      if (!res.ok) {
        const text = await res.text();
        // Some payment_status values aren't supported by every Ramp account /
        // API version (e.g. they return 422 "Invalid enum value"). Skip that
        // status and keep going so one unsupported value can't break the sync.
        if (res.status === 422 && /invalid enum value/i.test(text)) {
          console.warn(`[ramp] status ${paymentStatus} not supported by Ramp API, skipping: ${text.slice(0, 200)}`);
          url = null;
          break;
        }
        throw new Error(`Ramp bills request failed (${res.status}): ${text}`);
      }

      const json = (await res.json()) as { data?: any[]; page?: { next?: string | null } };
      const items = Array.isArray(json.data) ? json.data : [];
      rawCount += items.length;
      if (!sampleBill && items.length > 0) sampleBill = items[0];
      console.log(`[ramp] ${paymentStatus} page ${pageCount}: ${items.length} bills returned, next=${json.page?.next ?? "none"}`);

      for (const bill of items) {
        const status = pickString(bill?.payment_status, bill?.status).toUpperCase();
        if (status === "PAID" || status === "CANCELED" || status === "CANCELLED") {
          skipped += 1;
          skipReasons[`status:${status}`] = (skipReasons[`status:${status}`] || 0) + 1;
          continue;
        }

        const vendorName = extractVendorName(bill);
        const invoiceDate = parseDate(
          bill?.issued_at ?? bill?.issue_date ?? bill?.invoice_date ?? bill?.accounting_date ?? bill?.posting_date ?? bill?.created_at
        );
        const dueDate = parseDate(bill?.due_at ?? bill?.due_date ?? bill?.payment_due_date);
        const grossAmount = extractAmount(bill);
        // Net out vendor credits AND payments already APPLIED (not merely
        // scheduled) so the AP aging reflects the outstanding balance owed, not
        // the original gross invoice amount.
        let amount: number | null = null;
        if (grossAmount != null) {
          const remaining = Math.max(0, Math.abs(grossAmount) - extractAppliedCredits(bill));
          amount = Math.max(0, remaining - extractAppliedPayments(bill, remaining));
        }

        // A bill whose remaining balance nets to zero (fully covered by
        // credits + applied/released payments) is effectively paid — drop it
        // even though Ramp still reports it as OPEN while the ACH settles.
        if (grossAmount != null && Math.abs(grossAmount) > 0.005 && amount != null && amount <= 0.005) {
          skipped += 1;
          skipReasons["settled:zero-balance"] = (skipReasons["settled:zero-balance"] || 0) + 1;
          continue;
        }

        if (!vendorName || !invoiceDate || !dueDate || amount == null || isNaN(amount)) {
          skipped += 1;
          const missing: string[] = [];
          if (!vendorName) missing.push("vendor");
          if (!invoiceDate) missing.push("invoiceDate");
          if (!dueDate) missing.push("dueDate");
          if (amount == null || isNaN(amount)) missing.push("amount");
          const key = `missing:${missing.join(",")}`;
          skipReasons[key] = (skipReasons[key] || 0) + 1;
          continue;
        }

        const id = String(bill?.id ?? "");
        const parsed: RampBill = {
          id,
          invoiceNumber: pickString(bill?.invoice_number, bill?.number, bill?.id) || "N/A",
          vendorName,
          invoiceDate,
          dueDate,
          amount,
          paymentStatus: status || "OPEN",
          rampEntityId: pickString(bill?.entity_id, bill?.entity?.id) || null,
        };
        // Dedupe in case a bill appears under more than one status query.
        billsById.set(id || `${parsed.vendorName}||${parsed.invoiceNumber}`, parsed);
      }

      url = json.page?.next ?? null;
    }

    if (url) {
      console.warn(`[ramp] hit page cap (${MAX_PAGES_PER_STATUS}) for status ${paymentStatus}; stopping pagination`);
    }
  }

  const bills = Array.from(billsById.values());
  console.log(`[ramp] done: rawCount=${rawCount} kept=${bills.length} skipped=${skipped} reasons=${JSON.stringify(skipReasons)}`);
  if (bills.length === 0 && sampleBill) {
    console.log(`[ramp] sample bill keys: ${Object.keys(sampleBill).join(", ")}`);
    console.log(`[ramp] sample bill payload: ${JSON.stringify(sampleBill).slice(0, 2000)}`);
  }

  return { bills, skipped, rawCount, skipReasons, sampleBill };
}
