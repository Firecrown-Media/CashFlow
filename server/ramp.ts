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
    scope: "bills:read",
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
    bill?.vendor_name,
    bill?.vendor_remittance_account?.vendor_name,
    bill?.vendor_contact?.business_name,
    bill?.vendor_contact?.name,
    bill?.payee?.name,
  );
}

function extractAmount(bill: any): number | null {
  const a = bill?.amount;
  if (typeof a === "number") return a;
  if (a && typeof a.amount === "number") {
    // Ramp returns minor units (cents) in some endpoints. Heuristic:
    // if currency exponent suggests cents OR amount is integer-looking large value, divide by 100.
    // Ramp's bills API returns minor units, so divide by 100.
    return a.amount / 100;
  }
  if (typeof bill?.total_amount === "number") return bill.total_amount / 100;
  return null;
}

function parseDate(input: any): Date | null {
  if (!input) return null;
  const d = new Date(input);
  return isNaN(d.getTime()) ? null : d;
}

export async function fetchRampBills(): Promise<{ bills: RampBill[]; skipped: number; rawCount: number }> {
  const token = await getRampAccessToken();
  const bills: RampBill[] = [];
  let skipped = 0;
  let rawCount = 0;

  let url: string | null = `${RAMP_BASE_URL}/bills?page_size=100`;
  while (url) {
    const res: Response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Ramp bills request failed (${res.status}): ${text}`);
    }

    const json = (await res.json()) as { data?: any[]; page?: { next?: string | null } };
    const items = Array.isArray(json.data) ? json.data : [];
    rawCount += items.length;

    for (const bill of items) {
      const status = pickString(bill?.payment_status, bill?.status).toUpperCase();
      // Skip already-paid or canceled bills — they don't belong in AP aging.
      if (status === "PAID" || status === "CANCELED" || status === "CANCELLED") {
        skipped += 1;
        continue;
      }

      const vendorName = extractVendorName(bill);
      const invoiceDate = parseDate(bill?.issue_date ?? bill?.invoice_date ?? bill?.created_at);
      const dueDate = parseDate(bill?.due_date ?? bill?.payment_due_date);
      const amount = extractAmount(bill);

      if (!vendorName || !invoiceDate || !dueDate || amount == null || isNaN(amount)) {
        skipped += 1;
        continue;
      }

      bills.push({
        id: String(bill?.id ?? ""),
        invoiceNumber: pickString(bill?.invoice_number, bill?.number, bill?.id) || "N/A",
        vendorName,
        invoiceDate,
        dueDate,
        amount: Math.abs(amount),
        paymentStatus: status || "OPEN",
      });
    }

    url = json.page?.next ?? null;
  }

  return { bills, skipped, rawCount };
}
