import { useMemo, useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Landmark, Building2, Clock, Search, CalendarRange, Receipt, Banknote, Pencil, Check, X, Trash2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import {
  type ApAging as ApAgingRow,
  type ApPaidBill,
  type ApInstallment,
  type MmLocSettings,
  type MmLocDraw,
  isMotionMuseumCategory,
} from "@shared/schema";

const normVendorKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

const fmt = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (d: string | Date) =>
  new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

type BucketKey = "current" | "b1_30" | "b31_60" | "b61_90" | "b90_plus";

const BUCKETS: { key: BucketKey; label: string; color: string }[] = [
  { key: "current", label: "Current", color: "hsl(142 71% 45%)" },
  { key: "b1_30", label: "1–30 days", color: "hsl(48 96% 53%)" },
  { key: "b31_60", label: "31–60 days", color: "hsl(32 95% 50%)" },
  { key: "b61_90", label: "61–90 days", color: "hsl(15 90% 55%)" },
  { key: "b90_plus", label: "90+ days", color: "hsl(0 84% 60%)" },
];

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function daysPastDue(due: string | Date): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(due);
  d.setHours(0, 0, 0, 0);
  return Math.floor((today.getTime() - d.getTime()) / MS_PER_DAY);
}

function bucketFor(dpd: number): BucketKey {
  if (dpd <= 0) return "current";
  if (dpd <= 30) return "b1_30";
  if (dpd <= 60) return "b31_60";
  if (dpd <= 90) return "b61_90";
  return "b90_plus";
}

function emptyBuckets(): Record<BucketKey, number> {
  return { current: 0, b1_30: 0, b31_60: 0, b61_90: 0, b90_plus: 0 };
}

// Sunday-start week key (matches the main Cash Forecast weekly buckets)
function weekStart(d: Date): Date {
  const ws = new Date(d);
  ws.setHours(0, 0, 0, 0);
  ws.setDate(ws.getDate() - ws.getDay());
  return ws;
}

const fmtWeek = (d: Date) =>
  d.toLocaleDateString(undefined, { month: "short", day: "numeric" });

export default function MotionMuseum() {
  const { data: apDataRaw = [], isLoading } = useQuery<ApAgingRow[]>({
    queryKey: ["/api/ap-aging"],
  });
  const { data: paidBills = [] } = useQuery<ApPaidBill[]>({
    queryKey: ["/api/ap-paid"],
  });
  const { data: installments = [] } = useQuery<ApInstallment[]>({
    queryKey: ["/api/ap-installments"],
  });

  const [search, setSearch] = useState("");
  const { toast } = useToast();

  // Line of credit: credit limit + a ledger of draws/repayments
  const { data: locSettings } = useQuery<MmLocSettings>({
    queryKey: ["/api/mm-loc-settings"],
  });
  const { data: locDraws = [] } = useQuery<MmLocDraw[]>({
    queryKey: ["/api/mm-loc-draws"],
  });

  const [editingLimit, setEditingLimit] = useState(false);
  const [limitInput, setLimitInput] = useState("");
  const [locDate, setLocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [locAmount, setLocAmount] = useState("");
  const [locType, setLocType] = useState<"draw" | "repayment">("draw");
  const [locNote, setLocNote] = useState("");

  const creditLimit = Number(locSettings?.creditLimit) || 0;
  const locLedger = useMemo(
    () => [...locDraws].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id),
    [locDraws],
  );
  const totalDrawn = useMemo(
    () => locDraws.reduce((s, d) => s + (d.type === "repayment" ? -1 : 1) * (Number(d.amount) || 0), 0),
    [locDraws],
  );
  const available = creditLimit - totalDrawn;
  const pctUsed = creditLimit > 0 ? Math.min(100, Math.max(0, (totalDrawn / creditLimit) * 100)) : 0;

  const saveLimitMutation = useMutation({
    mutationFn: async (creditLimit: number) => {
      await apiRequest("PUT", "/api/mm-loc-settings", { creditLimit });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/mm-loc-settings"] });
      setEditingLimit(false);
      toast({ title: "Credit limit updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update credit limit", description: error.message, variant: "destructive" });
    },
  });

  const addLocEntryMutation = useMutation({
    mutationFn: async (entry: { date: string; amount: number; type: string; note?: string }) => {
      await apiRequest("POST", "/api/mm-loc-draws", entry);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/mm-loc-draws"] });
      setLocAmount("");
      setLocNote("");
      toast({ title: locType === "draw" ? "Draw recorded" : "Repayment recorded" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add entry", description: error.message, variant: "destructive" });
    },
  });

  const deleteLocEntryMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/mm-loc-draws/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/mm-loc-draws"] });
      toast({ title: "Entry removed" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to remove entry", description: error.message, variant: "destructive" });
    },
  });

  // Only Motion Museum bills live here.
  const apData = useMemo(
    () => apDataRaw.filter((ap) => isMotionMuseumCategory(ap.category)),
    [apDataRaw],
  );

  const paidSet = useMemo(
    () => new Set(paidBills.map((p) => `${normVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`)),
    [paidBills],
  );
  const isPaid = (ap: ApAgingRow) =>
    paidSet.has(`${normVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);

  const installmentsByInvoice = useMemo(() => {
    const map = new Map<string, ApInstallment[]>();
    for (const inst of installments) {
      const key = `${normVendorKey(inst.vendorName)}||${inst.invoiceNumber.trim()}`;
      const list = map.get(key) || [];
      list.push(inst);
      map.set(key, list);
    }
    return map;
  }, [installments]);

  // Aging totals + buckets (paid bills excluded, like the main AP Aging page)
  const totals = useMemo(() => {
    const buckets = emptyBuckets();
    let total = 0;
    let pastDue = 0;
    let billCount = 0;
    const vendors = new Set<string>();
    for (const ap of apData) {
      if (isPaid(ap)) continue;
      billCount += 1;
      const amt = Number(ap.amount) || 0;
      const dpd = daysPastDue(ap.dueDate);
      buckets[bucketFor(dpd)] += amt;
      total += amt;
      if (dpd > 0) pastDue += amt;
      vendors.add(normVendorKey(ap.vendorName));
    }
    return { buckets, total, pastDue, billCount, vendorCount: vendors.size };
  }, [apData, paidSet]);

  // Vendor aging matrix
  const vendorRows = useMemo(() => {
    const map = new Map<string, { vendorName: string; buckets: Record<BucketKey, number>; total: number; count: number }>();
    for (const ap of apData) {
      if (isPaid(ap)) continue;
      const key = normVendorKey(ap.vendorName);
      const amt = Number(ap.amount) || 0;
      const b = bucketFor(daysPastDue(ap.dueDate));
      let row = map.get(key);
      if (!row) {
        row = { vendorName: ap.vendorName.trim(), buckets: emptyBuckets(), total: 0, count: 0 };
        map.set(key, row);
      }
      row.buckets[b] += amt;
      row.total += amt;
      row.count += 1;
    }
    let rows = Array.from(map.values());
    const q = search.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.vendorName.toLowerCase().includes(q));
    return rows.sort((a, b) => b.total - a.total);
  }, [apData, search, paidSet]);

  const detailRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    let rows = [...apData];
    if (q) rows = rows.filter((r) => r.vendorName.toLowerCase().includes(q) || r.invoiceNumber.toLowerCase().includes(q));
    return rows.sort((a, b) => daysPastDue(b.dueDate) - daysPastDue(a.dueDate));
  }, [apData, search]);

  // Weekly forecast breakdown: same scheduling rules as the main Cash Forecast —
  // pay date = scheduled (override) date or due date, past dates clamp to today,
  // payment-plan installments split the bill, paid + card-assigned bills excluded.
  const weekly = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    type Ev = { date: Date; amount: number; vendor: string };
    const events: Ev[] = [];
    for (const ap of apData) {
      if (isPaid(ap)) continue;
      if (ap.creditCardId != null) continue;
      const key = `${normVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
      const plan = installmentsByInvoice.get(key);
      const billPayDate = () => {
        const d = ap.overridePayDate ? new Date(ap.overridePayDate) : new Date(ap.dueDate);
        return d < today ? new Date(today) : d;
      };
      if (plan && plan.length > 0) {
        let planned = 0;
        for (const inst of plan) {
          let d = new Date(inst.payDate);
          if (d < today) d = new Date(today);
          const amt = Number(inst.amount);
          planned += amt;
          events.push({ date: d, amount: amt, vendor: ap.vendorName.trim() });
        }
        const remainder = Math.round((Number(ap.amount) - planned) * 100) / 100;
        if (remainder > 0.005) events.push({ date: billPayDate(), amount: remainder, vendor: ap.vendorName.trim() });
      } else {
        events.push({ date: billPayDate(), amount: Number(ap.amount) || 0, vendor: ap.vendorName.trim() });
      }
    }

    if (events.length === 0) return { weeks: [] as Date[], rows: [] as { vendor: string; cells: number[]; total: number }[], weekTotals: [] as number[], grandTotal: 0 };

    // Build the contiguous week range from this week through the last event.
    const first = weekStart(today);
    let last = first;
    for (const ev of events) {
      const ws = weekStart(ev.date);
      if (ws > last) last = ws;
    }
    const weeks: Date[] = [];
    for (let w = new Date(first); w <= last; ) {
      weeks.push(new Date(w));
      w = new Date(w);
      w.setDate(w.getDate() + 7);
    }
    const weekIndex = new Map(weeks.map((w, i) => [w.toDateString(), i]));

    const rowMap = new Map<string, { vendor: string; cells: number[]; total: number }>();
    for (const ev of events) {
      const ws = weekStart(ev.date);
      const idx = weekIndex.get(ws.toDateString());
      if (idx == null) continue;
      const key = normVendorKey(ev.vendor);
      let row = rowMap.get(key);
      if (!row) {
        row = { vendor: ev.vendor, cells: new Array(weeks.length).fill(0), total: 0 };
        rowMap.set(key, row);
      }
      row.cells[idx] += ev.amount;
      row.total += ev.amount;
    }
    const rows = Array.from(rowMap.values()).sort((a, b) => b.total - a.total);
    const weekTotals = weeks.map((_, i) => rows.reduce((s, r) => s + r.cells[i], 0));
    const grandTotal = weekTotals.reduce((s, v) => s + v, 0);
    return { weeks, rows, weekTotals, grandTotal };
  }, [apData, paidSet, installmentsByInvoice]);

  const pctPastDue = totals.total > 0 ? (totals.pastDue / totals.total) * 100 : 0;

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-3" data-testid="text-page-title">
            <Landmark className="w-8 h-8 text-primary" />
            Motion Museum
          </h1>
          <p className="text-muted-foreground mt-1">
            Bills categorized "Motion Museum" are tracked here, separate from the main AP Aging and cash forecast.
          </p>
        </div>

        {/* Line of Credit tracker (always visible, independent of bill data) */}
        <Card data-testid="card-mm-loc">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Banknote className="w-5 h-5" /> Line of Credit
            </CardTitle>
            <CardDescription>
              Track draws and repayments against the Motion Museum line of credit.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Summary row */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">Credit Limit</p>
                  {!editingLimit && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={() => { setEditingLimit(true); setLimitInput(creditLimit ? String(creditLimit) : ""); }}
                      data-testid="button-edit-loc-limit"
                    >
                      <Pencil className="w-3 h-3" />
                    </Button>
                  )}
                </div>
                {editingLimit ? (
                  <div className="flex items-center gap-1 mt-1">
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={limitInput}
                      onChange={(e) => setLimitInput(e.target.value)}
                      className="h-8"
                      data-testid="input-loc-limit"
                    />
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      onClick={() => {
                        const n = Number(limitInput);
                        if (isFinite(n) && n >= 0) saveLimitMutation.mutate(n);
                      }}
                      disabled={saveLimitMutation.isPending}
                      data-testid="button-save-loc-limit"
                    >
                      <Check className="w-4 h-4" />
                    </Button>
                    <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setEditingLimit(false)} data-testid="button-cancel-loc-limit">
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                ) : (
                  <p className="text-2xl font-bold mt-1" data-testid="text-loc-limit">{fmt(creditLimit)}</p>
                )}
              </div>
              <div className="rounded-lg border p-4">
                <p className="text-sm text-muted-foreground">Drawn</p>
                <p className="text-2xl font-bold text-destructive mt-1" data-testid="text-loc-drawn">{fmt(totalDrawn)}</p>
                {creditLimit > 0 && (
                  <p className="text-xs text-muted-foreground mt-1">{pctUsed.toFixed(0)}% of limit used</p>
                )}
              </div>
              <div className="rounded-lg border p-4">
                <p className="text-sm text-muted-foreground">Available</p>
                <p className={`text-2xl font-bold mt-1 ${available < 0 ? "text-destructive" : "text-green-600 dark:text-green-400"}`} data-testid="text-loc-available">{available < 0 ? `−${fmt(Math.abs(available))}` : fmt(available)}</p>
                {available < 0 && <p className="text-xs text-destructive mt-1">Over the credit limit</p>}
              </div>
            </div>

            {/* Usage bar */}
            {creditLimit > 0 && (
              <div className="h-2 rounded-full bg-muted overflow-hidden" data-testid="bar-loc-usage">
                <div
                  className={`h-full rounded-full ${pctUsed >= 90 ? "bg-destructive" : pctUsed >= 70 ? "bg-amber-500" : "bg-primary"}`}
                  style={{ width: `${pctUsed}%` }}
                />
              </div>
            )}

            {/* Add draw / repayment */}
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <p className="text-xs text-muted-foreground mb-1">Type</p>
                <Select value={locType} onValueChange={(v) => setLocType(v as "draw" | "repayment")}>
                  <SelectTrigger className="h-9 w-[130px]" data-testid="select-loc-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draw">Draw</SelectItem>
                    <SelectItem value="repayment">Repayment</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">Date</p>
                <Input type="date" value={locDate} onChange={(e) => setLocDate(e.target.value)} className="h-9 w-[160px]" data-testid="input-loc-date" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">Amount</p>
                <Input type="number" min="0" step="0.01" placeholder="0.00" value={locAmount} onChange={(e) => setLocAmount(e.target.value)} className="h-9 w-[140px]" data-testid="input-loc-amount" />
              </div>
              <div className="flex-1 min-w-[160px]">
                <p className="text-xs text-muted-foreground mb-1">Note (optional)</p>
                <Input placeholder="e.g. exhibit construction" value={locNote} onChange={(e) => setLocNote(e.target.value)} className="h-9" data-testid="input-loc-note" />
              </div>
              <Button
                className="h-9"
                onClick={() => {
                  const n = Number(locAmount);
                  if (!locDate || !isFinite(n) || n <= 0) {
                    toast({ title: "Enter a date and a positive amount", variant: "destructive" });
                    return;
                  }
                  addLocEntryMutation.mutate({ date: locDate, amount: n, type: locType, note: locNote || undefined });
                }}
                disabled={addLocEntryMutation.isPending}
                data-testid="button-add-loc-entry"
              >
                <Plus className="w-4 h-4 mr-1" /> Add
              </Button>
            </div>

            {/* Ledger */}
            {locLedger.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Note</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="w-10"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {locLedger.map((d) => (
                      <TableRow key={d.id} data-testid={`row-loc-${d.id}`}>
                        <TableCell className="text-muted-foreground whitespace-nowrap">{fmtDate(d.date)}</TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${d.type === "repayment" ? "border-green-600 text-green-600 dark:border-green-400 dark:text-green-400" : "border-destructive text-destructive"}`}
                          >
                            {d.type === "repayment" ? "Repayment" : "Draw"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{d.note || "—"}</TableCell>
                        <TableCell className={`text-right tabular-nums font-medium ${d.type === "repayment" ? "text-green-600 dark:text-green-400" : ""}`}>
                          {d.type === "repayment" ? "−" : ""}{fmt(Number(d.amount) || 0)}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground"
                            onClick={() => deleteLocEntryMutation.mutate(d.id)}
                            disabled={deleteLocEntryMutation.isPending}
                            data-testid={`button-delete-loc-${d.id}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {isLoading ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : apData.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground" data-testid="text-empty">
              No bills categorized as "Motion Museum" yet. Set a bill's category to Motion Museum on the Cash Forecast page and it will move here automatically.
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Summary cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card data-testid="card-mm-total">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Receipt className="w-4 h-4" /> Total Outstanding
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-mm-total">{fmt(totals.total)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{totals.billCount} open bills</p>
                </CardContent>
              </Card>
              <Card data-testid="card-mm-past-due">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Clock className="w-4 h-4" /> Past Due
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold text-destructive" data-testid="text-mm-past-due">{fmt(totals.pastDue)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{pctPastDue.toFixed(0)}% of total outstanding</p>
                </CardContent>
              </Card>
              <Card data-testid="card-mm-vendors">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Building2 className="w-4 h-4" /> Vendors
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-mm-vendors">{totals.vendorCount}</p>
                  <p className="text-xs text-muted-foreground mt-1">with open balances</p>
                </CardContent>
              </Card>
            </div>

            {/* Weekly Forecast Breakdown */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <CalendarRange className="w-5 h-5" /> Weekly Forecast Breakdown
                </CardTitle>
                <CardDescription>
                  Projected Motion Museum payments by week (scheduled pay date or due date; past-due bills roll into this week). Paid and card-assigned bills are excluded.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {weekly.rows.length === 0 ? (
                  <p className="text-muted-foreground text-sm py-4" data-testid="text-mm-forecast-empty">
                    No upcoming Motion Museum payments to forecast.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="min-w-[180px]">Vendor</TableHead>
                          {weekly.weeks.map((w, i) => (
                            <TableHead key={i} className="text-right whitespace-nowrap">
                              Wk of {fmtWeek(w)}
                            </TableHead>
                          ))}
                          <TableHead className="text-right">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {weekly.rows.map((row) => (
                          <TableRow key={row.vendor} data-testid={`row-mm-forecast-${row.vendor}`}>
                            <TableCell className="font-medium">{row.vendor}</TableCell>
                            {row.cells.map((v, i) => (
                              <TableCell key={i} className="text-right tabular-nums text-muted-foreground">
                                {v ? fmt(v) : "—"}
                              </TableCell>
                            ))}
                            <TableCell className="text-right tabular-nums font-semibold">{fmt(row.total)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                      <tfoot>
                        <TableRow className="border-t-2">
                          <TableCell className="font-bold">Total Outflows</TableCell>
                          {weekly.weekTotals.map((v, i) => (
                            <TableCell key={i} className="text-right tabular-nums font-bold" data-testid={`text-mm-week-total-${i}`}>
                              {v ? fmt(v) : "—"}
                            </TableCell>
                          ))}
                          <TableCell className="text-right tabular-nums font-bold" data-testid="text-mm-grand-total">
                            {fmt(weekly.grandTotal)}
                          </TableCell>
                        </TableRow>
                      </tfoot>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Search */}
            <div className="relative max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search vendor or invoice…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
                data-testid="input-mm-search"
              />
            </div>

            {/* Vendor aging matrix */}
            <Card>
              <CardHeader>
                <CardTitle>Aging by Vendor</CardTitle>
                <CardDescription>Outstanding Motion Museum balance per vendor across aging buckets</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
                        {BUCKETS.map((b) => (
                          <TableHead key={b.key} className="text-right">{b.label}</TableHead>
                        ))}
                        <TableHead className="text-right">Total</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {vendorRows.map((row) => (
                        <TableRow key={row.vendorName} data-testid={`row-mm-vendor-${row.vendorName}`}>
                          <TableCell className="font-medium">{row.vendorName}</TableCell>
                          {BUCKETS.map((b) => (
                            <TableCell key={b.key} className="text-right tabular-nums text-muted-foreground">
                              {row.buckets[b.key] ? fmt(row.buckets[b.key]) : "—"}
                            </TableCell>
                          ))}
                          <TableCell className="text-right tabular-nums font-semibold">{fmt(row.total)}</TableCell>
                        </TableRow>
                      ))}
                      {vendorRows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={BUCKETS.length + 2} className="text-center text-muted-foreground py-8">
                            No vendors match your search.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                    {vendorRows.length > 0 && (
                      <tfoot>
                        <TableRow className="border-t-2">
                          <TableCell className="font-bold">Total</TableCell>
                          {BUCKETS.map((b) => (
                            <TableCell key={b.key} className="text-right tabular-nums font-bold">
                              {fmt(vendorRows.reduce((s, r) => s + r.buckets[b.key], 0))}
                            </TableCell>
                          ))}
                          <TableCell className="text-right tabular-nums font-bold">
                            {fmt(vendorRows.reduce((s, r) => s + r.total, 0))}
                          </TableCell>
                        </TableRow>
                      </tfoot>
                    )}
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Bill detail */}
            <Card>
              <CardHeader>
                <CardTitle>Bill Detail</CardTitle>
                <CardDescription>Every open Motion Museum bill, oldest first</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Invoice Date</TableHead>
                        <TableHead>Due Date</TableHead>
                        <TableHead className="text-right">Days Past Due</TableHead>
                        <TableHead>Bucket</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detailRows.map((ap) => {
                        const amt = Number(ap.amount) || 0;
                        const dpd = daysPastDue(ap.dueDate);
                        const b = BUCKETS.find((x) => x.key === bucketFor(dpd))!;
                        const paid = isPaid(ap);
                        const onCard = ap.creditCardId != null;
                        return (
                          <TableRow key={ap.id} className={paid || onCard ? "opacity-60" : ""} data-testid={`row-mm-bill-${ap.id}`}>
                            <TableCell className="font-medium">
                              <span className="flex items-center gap-2 flex-wrap">
                                {ap.vendorName}
                                {paid && <Badge variant="outline" className="text-[10px] border-green-600 text-green-600 dark:border-green-400 dark:text-green-400">Paid</Badge>}
                                {onCard && <Badge variant="secondary" className="text-[10px]">On Card</Badge>}
                              </span>
                            </TableCell>
                            <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ap.invoiceDate)}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ap.dueDate)}</TableCell>
                            <TableCell className="text-right tabular-nums">{dpd > 0 ? dpd : "—"}</TableCell>
                            <TableCell>
                              <span className="inline-flex items-center gap-1.5 text-xs">
                                <span className="w-2.5 h-2.5 rounded-sm" style={{ background: b.color }} />
                                {b.label}
                              </span>
                            </TableCell>
                            <TableCell className="text-right tabular-nums font-medium">{fmt(amt)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
