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
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { Receipt, Building2, Clock, Search, ArrowUp, ArrowDown, ChevronsUpDown, CreditCard } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { type ApAging as ApAgingRow, type ApPaidBill, type ApPartialPayment, type Entity as EntityRow, isMotionMuseumCategory } from "@shared/schema";

const normVendorKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

const fmt = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtCompact = (n: number) =>
  `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

const fmtDate = (d: string | Date) =>
  new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

type BucketKey = "current" | "b1_30" | "b31_60" | "b61_90" | "b90_plus";
type SortKey = BucketKey | "vendor" | "total";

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

export default function ApAging() {
  const { toast } = useToast();
  const { data: apDataRaw = [], isLoading } = useQuery<ApAgingRow[]>({
    queryKey: ["/api/ap-aging"],
  });

  // Entities: show which legal entity each bill belongs to (and allow fixing it).
  const { data: entitiesData = [] } = useQuery<EntityRow[]>({
    queryKey: ["/api/entities"],
  });
  const activeEntities = useMemo(
    () => entitiesData.filter((e) => e.active).sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name)),
    [entitiesData],
  );
  const defaultEntityId = useMemo(
    () => entitiesData.find((e) => e.isDefault)?.id ?? entitiesData[0]?.id ?? 0,
    [entitiesData],
  );
  // Rows with null/0 belong to the default entity.
  const resolveEntityId = (id: number | null | undefined) => (id == null || id === 0 ? defaultEntityId : id);
  const showEntityColumn = activeEntities.length > 1;

  const entityMutation = useMutation({
    mutationFn: async ({ id, entityId }: { id: number; entityId: number }) => {
      const res = await apiRequest("PATCH", `/api/ap-aging/${id}/entity`, { entityId });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      toast({ title: "Entity updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update entity", description: error.message, variant: "destructive" });
    },
  });

  // Motion Museum bills are tracked on their own dedicated page.
  const apData = useMemo(
    () => apDataRaw.filter((ap) => !isMotionMuseumCategory(ap.category)),
    [apDataRaw],
  );

  const { data: paidBills = [] } = useQuery<ApPaidBill[]>({
    queryKey: ["/api/ap-paid"],
  });

  // Bills manually marked as paid (vendor + invoice) are settled: excluded from
  // totals and the vendor aging matrix, and shown dimmed in the detail table.
  const paidSet = useMemo(
    () => new Set(paidBills.map((p) => `${normVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`)),
    [paidBills],
  );
  const isPaid = (ap: ApAgingRow) => paidSet.has(`${normVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);

  // Partial payments (applied on the Cash Forecast page) reduce what's still
  // owed on a bill; this page shows the remaining balance.
  const { data: partialPayments = [] } = useQuery<ApPartialPayment[]>({
    queryKey: ["/api/ap-partial"],
  });
  const partialMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of partialPayments) m.set(`${normVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`, Number(p.amountPaid) || 0);
    return m;
  }, [partialPayments]);
  const partialPaidOn = (ap: ApAgingRow) => partialMap.get(`${normVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`) || 0;
  const remainingAmt = (ap: ApAgingRow) => Math.max(0, Math.round(((Number(ap.amount) || 0) - partialPaidOn(ap)) * 100) / 100);

  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("total");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "vendor" ? "asc" : "desc");
    }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col) return <ChevronsUpDown className="w-3.5 h-3.5 opacity-40" />;
    return sortDir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />;
  }

  const totals = useMemo(() => {
    const buckets = emptyBuckets();
    let total = 0;
    let pastDue = 0;
    let onCard = 0;
    let onCardCount = 0;
    let billCount = 0;
    const vendors = new Set<string>();
    for (const ap of apData) {
      if (isPaid(ap)) continue;
      billCount += 1;
      const amt = (Number(ap.amount) || 0) <= 0 ? (Number(ap.amount) || 0) : remainingAmt(ap);
      const dpd = daysPastDue(ap.dueDate);
      const b = bucketFor(dpd);
      buckets[b] += amt;
      total += amt;
      if (dpd > 0) pastDue += amt;
      if (ap.creditCardId != null) {
        onCard += amt;
        onCardCount += 1;
      }
      vendors.add(ap.vendorName.trim().toLowerCase());
    }
    return { buckets, total, pastDue, onCard, onCardCount, billCount, vendorCount: vendors.size };
  }, [apData, paidSet, partialMap]);

  // Vendor aging matrix: one row per vendor with a column per bucket.
  // Each bucket also keeps the underlying bills so cells can show them on hover.
  const vendorRows = useMemo(() => {
    const map = new Map<string, { vendorName: string; buckets: Record<BucketKey, number>; bucketBills: Record<BucketKey, ApAgingRow[]>; total: number; count: number; onCard: boolean }>();
    for (const ap of apData) {
      if (isPaid(ap)) continue;
      const key = ap.vendorName.trim().toLowerCase();
      const amt = (Number(ap.amount) || 0) <= 0 ? (Number(ap.amount) || 0) : remainingAmt(ap);
      const b = bucketFor(daysPastDue(ap.dueDate));
      let row = map.get(key);
      if (!row) {
        row = {
          vendorName: ap.vendorName.trim(),
          buckets: emptyBuckets(),
          bucketBills: { current: [], b1_30: [], b31_60: [], b61_90: [], b90_plus: [] },
          total: 0,
          count: 0,
          onCard: false,
        };
        map.set(key, row);
      }
      row.buckets[b] += amt;
      row.bucketBills[b].push(ap);
      row.total += amt;
      row.count += 1;
      if (ap.creditCardId != null) row.onCard = true;
    }
    let rows = Array.from(map.values());
    const q = search.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.vendorName.toLowerCase().includes(q));
    return rows.sort((a, b) => {
      let cmp: number;
      if (sortKey === "vendor") cmp = a.vendorName.localeCompare(b.vendorName);
      else if (sortKey === "total") cmp = a.total - b.total;
      else cmp = a.buckets[sortKey] - b.buckets[sortKey];
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [apData, search, sortKey, sortDir, paidSet, partialMap]);

  const detailRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    let rows = [...apData];
    if (q) rows = rows.filter((r) => r.vendorName.toLowerCase().includes(q) || r.invoiceNumber.toLowerCase().includes(q));
    return rows.sort((a, b) => daysPastDue(b.dueDate) - daysPastDue(a.dueDate));
  }, [apData, search]);

  const chartData = BUCKETS.map((b) => ({ name: b.label, value: totals.buckets[b.key], color: b.color }));

  const pctPastDue = totals.total > 0 ? (totals.pastDue / totals.total) * 100 : 0;

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-3" data-testid="text-page-title">
            <Receipt className="w-8 h-8 text-primary" />
            Accounts Payable Aging
          </h1>
          <p className="text-muted-foreground mt-1">
            Outstanding vendor bills imported from Ramp, grouped by how overdue they are. Days past due are calculated as of today.
          </p>
        </div>

        {isLoading ? (
          <p className="text-muted-foreground">Loading aging data…</p>
        ) : apData.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground" data-testid="text-empty">
              No AP aging data yet. Sync your bills from Ramp on the Cash Forecast page and they'll show up here automatically.
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Summary cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <Card data-testid="card-total-outstanding">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Receipt className="w-4 h-4" /> Total Outstanding
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-total-outstanding">{fmt(totals.total)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{totals.billCount} open bills</p>
                </CardContent>
              </Card>
              <Card data-testid="card-past-due">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Clock className="w-4 h-4" /> Past Due
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold text-destructive" data-testid="text-past-due">{fmt(totals.pastDue)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{pctPastDue.toFixed(0)}% of total outstanding</p>
                </CardContent>
              </Card>
              <Card data-testid="card-vendors">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Building2 className="w-4 h-4" /> Vendors
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-vendor-count">{totals.vendorCount}</p>
                  <p className="text-xs text-muted-foreground mt-1">with open balances</p>
                </CardContent>
              </Card>
              <Card data-testid="card-on-card">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <CreditCard className="w-4 h-4" /> Set to Credit Card
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-on-card">{fmt(totals.onCard)}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {totals.onCardCount > 0 ? `${totals.onCardCount} bills to be charged` : "none charged to a card"}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Bucket breakdown: chart + per-bucket totals */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Aging Buckets</CardTitle>
                  <CardDescription>Outstanding balance by age of bill</CardDescription>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={chartData} margin={{ top: 10, right: 10, left: 10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 12 }} className="text-muted-foreground" />
                      <YAxis tickFormatter={(v) => fmtCompact(Number(v))} tick={{ fontSize: 12 }} width={70} />
                      <Tooltip
                        formatter={(v) => fmt(Number(v))}
                        contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8 }}
                      />
                      <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                        {chartData.map((entry, i) => (
                          <Cell key={i} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Breakdown</CardTitle>
                  <CardDescription>Share of total by bucket</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {BUCKETS.map((b) => {
                    const val = totals.buckets[b.key];
                    const pct = totals.total > 0 ? (val / totals.total) * 100 : 0;
                    return (
                      <div key={b.key} data-testid={`bucket-${b.key}`}>
                        <div className="flex items-center justify-between text-sm mb-1">
                          <span className="flex items-center gap-2">
                            <span className="w-3 h-3 rounded-sm" style={{ background: b.color }} />
                            {b.label}
                          </span>
                          <span className="font-semibold tabular-nums">{fmt(val)}</span>
                        </div>
                        <div className="h-2 rounded-full bg-secondary overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: b.color }} />
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </div>

            {/* Search */}
            <div className="relative max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search vendor or invoice…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
                data-testid="input-search"
              />
            </div>

            {/* Vendor aging matrix */}
            <Card>
              <CardHeader>
                <CardTitle>Aging by Vendor</CardTitle>
                <CardDescription>Outstanding balance per vendor across aging buckets</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>
                          <button
                            type="button"
                            onClick={() => toggleSort("vendor")}
                            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                            data-testid="sort-vendor"
                          >
                            Vendor
                            <SortIcon col="vendor" />
                          </button>
                        </TableHead>
                        {BUCKETS.map((b) => (
                          <TableHead key={b.key} className="text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort(b.key)}
                              className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                              data-testid={`sort-${b.key}`}
                            >
                              {b.label}
                              <SortIcon col={b.key} />
                            </button>
                          </TableHead>
                        ))}
                        <TableHead className="text-right">
                          <button
                            type="button"
                            onClick={() => toggleSort("total")}
                            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                            data-testid="sort-total"
                          >
                            Total
                            <SortIcon col="total" />
                          </button>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {vendorRows.map((row) => (
                        <TableRow key={row.vendorName} data-testid={`row-vendor-${row.vendorName}`}>
                          <TableCell className="font-medium">
                            <span className="flex items-center gap-2">
                              {row.vendorName}
                              {row.onCard && (
                                <Badge variant="secondary" className="text-[10px]">On Card</Badge>
                              )}
                            </span>
                          </TableCell>
                          {BUCKETS.map((b) => (
                            <TableCell key={b.key} className="text-right tabular-nums text-muted-foreground">
                              {row.buckets[b.key] ? (
                                <HoverCard openDelay={150} closeDelay={80}>
                                  <HoverCardTrigger asChild>
                                    <span
                                      className="cursor-help underline decoration-dotted decoration-muted-foreground/50 underline-offset-4"
                                      data-testid={`cell-${row.vendorName}-${b.key}`}
                                    >
                                      {fmt(row.buckets[b.key])}
                                    </span>
                                  </HoverCardTrigger>
                                  <HoverCardContent align="end" className="w-96 p-3">
                                    <div className="text-sm font-semibold mb-2">
                                      {row.vendorName} — {b.label}
                                    </div>
                                    <div className="max-h-64 overflow-y-auto">
                                      <table className="w-full text-xs">
                                        <thead>
                                          <tr className="text-muted-foreground text-left">
                                            <th className="font-medium pb-1 pr-2">Invoice</th>
                                            <th className="font-medium pb-1 pr-2">Due</th>
                                            <th className="font-medium pb-1 text-right">Amount</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {[...row.bucketBills[b.key]]
                                            .sort((x, y) => new Date(x.dueDate).getTime() - new Date(y.dueDate).getTime())
                                            .map((bill) => (
                                              <tr key={bill.id} className="border-t border-border/50">
                                                <td className="py-1 pr-2 max-w-[10rem] truncate">{bill.invoiceNumber || "—"}</td>
                                                <td className="py-1 pr-2 whitespace-nowrap">{fmtDate(bill.dueDate)}</td>
                                                <td className="py-1 text-right tabular-nums whitespace-nowrap">
                                                  {(Number(bill.amount) || 0) <= 0
                                                    ? fmt(Number(bill.amount) || 0)
                                                    : fmt(remainingAmt(bill))}
                                                </td>
                                              </tr>
                                            ))}
                                        </tbody>
                                        <tfoot>
                                          <tr className="border-t font-semibold">
                                            <td className="py-1 pr-2" colSpan={2}>
                                              {row.bucketBills[b.key].length} bill{row.bucketBills[b.key].length === 1 ? "" : "s"}
                                            </td>
                                            <td className="py-1 text-right tabular-nums">{fmt(row.buckets[b.key])}</td>
                                          </tr>
                                        </tfoot>
                                      </table>
                                    </div>
                                  </HoverCardContent>
                                </HoverCard>
                              ) : (
                                "—"
                              )}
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
                <CardDescription>Every open bill, oldest first</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
                        {showEntityColumn && <TableHead data-testid="th-entity">Entity</TableHead>}
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Invoice Date</TableHead>
                        <TableHead>Due Date</TableHead>
                        <TableHead className="text-right">Days Past Due</TableHead>
                        <TableHead>Bucket</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detailRows.map((ap) => {
                        const grossAmt = Number(ap.amount) || 0;
                        const isCredit = grossAmt <= 0;
                        const partial = isCredit ? 0 : partialPaidOn(ap);
                        const amt = isCredit ? grossAmt : remainingAmt(ap);
                        const dpd = daysPastDue(ap.dueDate);
                        const b = BUCKETS.find((x) => x.key === bucketFor(dpd))!;
                        const onCard = ap.creditCardId != null;
                        const paid = isPaid(ap);
                        return (
                          <TableRow key={ap.id} className={onCard || paid ? "opacity-60" : ""} data-testid={`row-bill-${ap.id}`}>
                            <TableCell className="font-medium">
                              <span className="flex items-center gap-2 flex-wrap">
                                {ap.vendorName}
                                {paid && <Badge variant="outline" className="text-[10px] border-green-600 text-green-600 dark:border-green-400 dark:text-green-400">Paid</Badge>}
                                {onCard && <Badge variant="secondary" className="text-[10px]">On Card</Badge>}
                                {!paid && partial > 0 && <Badge variant="outline" className="text-[10px] border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400">Partly Paid</Badge>}
                                {isCredit && <Badge variant="outline" className="text-[10px]">Credit</Badge>}
                              </span>
                            </TableCell>
                            {showEntityColumn && (
                              <TableCell data-testid={`td-entity-${ap.id}`}>
                                <Select
                                  value={String(resolveEntityId(ap.entityId))}
                                  onValueChange={(v) => {
                                    const newEntityId = parseInt(v);
                                    entityMutation.mutate({ id: ap.id, entityId: newEntityId });
                                  }}
                                >
                                  <SelectTrigger className="h-7 w-36 text-xs" data-testid={`select-entity-${ap.id}`}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {activeEntities.map((e) => (
                                      <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </TableCell>
                            )}
                            <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                            <TableCell className="text-muted-foreground">{ap.category || "—"}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ap.invoiceDate)}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ap.dueDate)}</TableCell>
                            <TableCell className="text-right tabular-nums">{dpd > 0 ? dpd : "—"}</TableCell>
                            <TableCell>
                              <span className="inline-flex items-center gap-1.5 text-xs">
                                <span className="w-2.5 h-2.5 rounded-sm" style={{ background: b.color }} />
                                {b.label}
                              </span>
                            </TableCell>
                            <TableCell className="text-right tabular-nums font-medium">
                              {!paid && partial > 0 ? (
                                <span className="flex flex-col items-end">
                                  <span className="text-xs text-muted-foreground line-through">{fmt(grossAmt)}</span>
                                  <span>{fmt(amt)}</span>
                                </span>
                              ) : (
                                fmt(grossAmt)
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                      {detailRows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={showEntityColumn ? 9 : 8} className="text-center text-muted-foreground py-8">
                            No bills match your search.
                          </TableCell>
                        </TableRow>
                      )}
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
