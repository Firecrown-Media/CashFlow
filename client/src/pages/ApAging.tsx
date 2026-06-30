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
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { Receipt, Building2, Clock, Search, ArrowUp, ArrowDown, ChevronsUpDown, CreditCard, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { type ApAging } from "@shared/schema";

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
  const { data: apData = [], isLoading } = useQuery<ApAging[]>({
    queryKey: ["/api/ap-aging"],
  });

  const { toast } = useToast();
  const { canAccess } = useAuth();
  const canSync = canAccess("forecast") || canAccess("ap-priority");

  const syncRampMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/ap-aging/sync-ramp");
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ap-vendor-priorities"] });
      const skippedNote = data?.skippedCount ? `, ${data.skippedCount} skipped` : "";
      const flagsNote = data?.flagsRemoved ? ` ${data.flagsRemoved} paid vendor flag${data.flagsRemoved === 1 ? "" : "s"} cleared.` : "";
      const reasons = data?.skipReasons && Object.keys(data.skipReasons).length
        ? ` (${Object.entries(data.skipReasons).map(([k, v]) => `${k}: ${v}`).join("; ")})`
        : "";
      toast({
        title: `Synced ${data?.importedCount ?? 0} of ${data?.rawCount ?? 0} bills from Ramp${skippedNote}`,
        description: `${reasons}${flagsNote}`.trim() || undefined,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to sync from Ramp", description: error.message, variant: "destructive" });
    },
  });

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
    const vendors = new Set<string>();
    for (const ap of apData) {
      const amt = Number(ap.amount) || 0;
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
    return { buckets, total, pastDue, onCard, onCardCount, vendorCount: vendors.size };
  }, [apData]);

  // Vendor aging matrix: one row per vendor with a column per bucket.
  const vendorRows = useMemo(() => {
    const map = new Map<string, { vendorName: string; buckets: Record<BucketKey, number>; total: number; count: number; onCard: boolean }>();
    for (const ap of apData) {
      const key = ap.vendorName.trim().toLowerCase();
      const amt = Number(ap.amount) || 0;
      const b = bucketFor(daysPastDue(ap.dueDate));
      let row = map.get(key);
      if (!row) {
        row = { vendorName: ap.vendorName.trim(), buckets: emptyBuckets(), total: 0, count: 0, onCard: false };
        map.set(key, row);
      }
      row.buckets[b] += amt;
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
  }, [apData, search, sortKey, sortDir]);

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
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight flex items-center gap-3" data-testid="text-page-title">
              <Receipt className="w-8 h-8 text-primary" />
              Accounts Payable Aging
            </h1>
            <p className="text-muted-foreground mt-1">
              Outstanding vendor bills imported from Ramp, grouped by how overdue they are. Days past due are calculated as of today.
            </p>
          </div>
          {canSync && (
            <Button
              onClick={() => syncRampMutation.mutate()}
              disabled={syncRampMutation.isPending}
              data-testid="button-sync-ramp"
              title="Replace AP aging with the latest open bills from Ramp"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${syncRampMutation.isPending ? "animate-spin" : ""}`} />
              {syncRampMutation.isPending ? "Syncing..." : "Sync from Ramp"}
            </Button>
          )}
        </div>

        {isLoading ? (
          <p className="text-muted-foreground">Loading aging data…</p>
        ) : apData.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground" data-testid="text-empty">
              No AP aging data yet. {canSync ? 'Click "Sync from Ramp" to pull your open bills and generate the aging report.' : "Ask an admin to sync bills from Ramp to generate the aging report."}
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
                  <p className="text-xs text-muted-foreground mt-1">{apData.length} open bills</p>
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
                <CardDescription>Every open bill, oldest first</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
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
                        const amt = Number(ap.amount) || 0;
                        const isCredit = amt <= 0;
                        const dpd = daysPastDue(ap.dueDate);
                        const b = BUCKETS.find((x) => x.key === bucketFor(dpd))!;
                        const onCard = ap.creditCardId != null;
                        return (
                          <TableRow key={ap.id} className={onCard ? "opacity-60" : ""} data-testid={`row-bill-${ap.id}`}>
                            <TableCell className="font-medium">
                              <span className="flex items-center gap-2 flex-wrap">
                                {ap.vendorName}
                                {onCard && <Badge variant="secondary" className="text-[10px]">On Card</Badge>}
                                {isCredit && <Badge variant="outline" className="text-[10px]">Credit</Badge>}
                              </span>
                            </TableCell>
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
                            <TableCell className="text-right tabular-nums font-medium">{fmt(amt)}</TableCell>
                          </TableRow>
                        );
                      })}
                      {detailRows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={8} className="text-center text-muted-foreground py-8">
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
