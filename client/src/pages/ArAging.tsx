import { useMemo, useRef, useState } from "react";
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
import { Button } from "@/components/ui/button";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { Receipt, Users, AlertTriangle, Clock, Search, ArrowUp, ArrowDown, ChevronsUpDown, Ban, RotateCcw, Upload, CalendarClock } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { type ArAging, type ArUncollectableCustomer, type ArCustomerHistory } from "@shared/schema";

// Mirror the backend's customer-name normalization (trim, collapse whitespace,
// lowercase) so uncollectable matching lines up with the server.
const normName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

const fmt = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtCompact = (n: number) =>
  `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

const fmtDate = (d: string | Date) =>
  new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

type BucketKey = "current" | "b1_30" | "b31_60" | "b61_90" | "b90_plus";
type SortKey = BucketKey | "customer" | "total";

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

export default function ArAging() {
  const { data: arData = [], isLoading } = useQuery<ArAging[]>({
    queryKey: ["/api/ar-aging"],
  });

  const { toast } = useToast();

  const { data: uncollectableCustomers = [] } = useQuery<ArUncollectableCustomer[]>({
    queryKey: ["/api/ar-uncollectable"],
  });

  const { data: customerHistory = [] } = useQuery<ArCustomerHistory[]>({
    queryKey: ["/api/ar-customer-history"],
  });

  const historyFileRef = useRef<HTMLInputElement>(null);

  const importHistoryMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/ar-customer-history/import", { method: "POST", body: formData });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ar-customer-history"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ar-aging"] });
      toast({ title: `Avg Days to Pay imported: ${data.importedCount} customers${data.skippedCount ? `, ${data.skippedCount} skipped` : ""}` });
    },
    onError: (e: any) => toast({ title: "Failed to import Avg Days to Pay", description: e.message, variant: "destructive" }),
  });

  const handleHistoryFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) importHistoryMutation.mutate(file);
    e.target.value = "";
  };

  // Normalized set of customer names currently flagged uncollectable.
  const uncollectableSet = useMemo(
    () => new Set(uncollectableCustomers.map((c) => normName(c.customerName))),
    [uncollectableCustomers],
  );

  const markMutation = useMutation({
    mutationFn: async (customerName: string) => {
      await apiRequest("POST", "/api/ar-uncollectable", { customerName });
    },
    onSuccess: (_d, customerName) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ar-uncollectable"] });
      toast({ title: "Marked uncollectable", description: `${customerName}'s invoices are excluded from forecast inflows.` });
    },
    onError: (e: any) => toast({ title: "Failed to mark", description: e.message, variant: "destructive" }),
  });

  const unmarkMutation = useMutation({
    mutationFn: async (customerName: string) => {
      await apiRequest("DELETE", "/api/ar-uncollectable", { customerName });
    },
    onSuccess: (_d, customerName) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ar-uncollectable"] });
      toast({ title: "Restored", description: `${customerName}'s invoices count toward forecast inflows again.` });
    },
    onError: (e: any) => toast({ title: "Failed to restore", description: e.message, variant: "destructive" }),
  });

  const toggleUncollectable = (customerName: string) => {
    if (uncollectableSet.has(normName(customerName))) unmarkMutation.mutate(customerName);
    else markMutation.mutate(customerName);
  };

  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("total");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "customer" ? "asc" : "desc");
    }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col) return <ChevronsUpDown className="w-3.5 h-3.5 opacity-40" />;
    return sortDir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />;
  }

  // Active receivables exclude written-off invoices (bad debt, no longer collectable).
  const active = useMemo(() => arData.filter((ar) => !ar.writtenOff), [arData]);
  const writtenOffCount = arData.length - active.length;

  const totals = useMemo(() => {
    const buckets = emptyBuckets();
    let total = 0;
    let pastDue = 0;
    let inCollections = 0;
    const customers = new Set<string>();
    for (const ar of active) {
      const amt = Number(ar.amount) || 0;
      const dpd = daysPastDue(ar.dueDate);
      const b = bucketFor(dpd);
      buckets[b] += amt;
      total += amt;
      if (dpd > 0) pastDue += amt;
      if (ar.inCollections) inCollections += amt;
      customers.add(ar.customerName.trim().toLowerCase());
    }
    return { buckets, total, pastDue, inCollections, customerCount: customers.size };
  }, [active]);

  // Customer aging matrix: one row per customer with a column per bucket.
  const customerRows = useMemo(() => {
    const map = new Map<string, { customerName: string; buckets: Record<BucketKey, number>; total: number; count: number; inCollections: boolean }>();
    for (const ar of active) {
      const key = ar.customerName.trim().toLowerCase();
      const amt = Number(ar.amount) || 0;
      const b = bucketFor(daysPastDue(ar.dueDate));
      let row = map.get(key);
      if (!row) {
        row = { customerName: ar.customerName.trim(), buckets: emptyBuckets(), total: 0, count: 0, inCollections: false };
        map.set(key, row);
      }
      row.buckets[b] += amt;
      row.total += amt;
      row.count += 1;
      if (ar.inCollections) row.inCollections = true;
    }
    let rows = Array.from(map.values());
    const q = search.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.customerName.toLowerCase().includes(q));
    return rows.sort((a, b) => {
      let cmp: number;
      if (sortKey === "customer") cmp = a.customerName.localeCompare(b.customerName);
      else if (sortKey === "total") cmp = a.total - b.total;
      else cmp = a.buckets[sortKey] - b.buckets[sortKey];
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [active, search, sortKey, sortDir]);

  const detailRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    let rows = [...arData];
    if (q) rows = rows.filter((r) => r.customerName.toLowerCase().includes(q) || r.invoiceNumber.toLowerCase().includes(q));
    return rows.sort((a, b) => daysPastDue(b.dueDate) - daysPastDue(a.dueDate));
  }, [arData, search]);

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
              Accounts Receivable Aging
            </h1>
            <p className="text-muted-foreground mt-1">
              Outstanding customer invoices grouped by how overdue they are. Days past due are calculated as of today.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={historyFileRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={handleHistoryFileChange}
              data-testid="input-history-file"
            />
            <Button
              variant="outline"
              onClick={() => historyFileRef.current?.click()}
              disabled={importHistoryMutation.isPending}
              data-testid="button-import-history"
            >
              <Upload className="w-4 h-4 mr-2" />
              {importHistoryMutation.isPending ? "Importing..." : "Import Avg Days to Pay"}
            </Button>
          </div>
        </div>

        {customerHistory.length > 0 && (
          <Card data-testid="card-customer-history">
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-primary" /> Customer Average Days to Pay
              </CardTitle>
              <CardDescription>
                Imported average days each customer takes to pay from the invoice date. Used to project AR collection dates in the Cash Forecast. Re-import to replace.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ScrollArea className="h-64 border rounded-lg">
                <Table>
                  <TableHeader className="sticky top-0 bg-background z-10">
                    <TableRow>
                      <TableHead>Customer</TableHead>
                      <TableHead className="text-right">Avg Days to Pay</TableHead>
                      <TableHead className="text-right">Invoice Count</TableHead>
                      <TableHead>Last Updated</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customerHistory.map((ch) => (
                      <TableRow key={ch.id} data-testid={`history-row-${ch.id}`}>
                        <TableCell className="font-medium">{ch.customerName}</TableCell>
                        <TableCell className="text-right font-mono">{ch.avgDaysToPay}</TableCell>
                        <TableCell className="text-right font-mono">{ch.invoiceCount || "—"}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {ch.lastUpdated ? format(new Date(ch.lastUpdated), "MMM d, yyyy") : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </CardContent>
          </Card>
        )}

        {isLoading ? (
          <p className="text-muted-foreground">Loading aging data…</p>
        ) : arData.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground" data-testid="text-empty">
              No AR aging data yet. Import accounts receivable on the Cash Forecast page to see aging buckets here.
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
                  <p className="text-xs text-muted-foreground mt-1">{active.length} open invoices</p>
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
              <Card data-testid="card-customers">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Users className="w-4 h-4" /> Customers
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-customer-count">{totals.customerCount}</p>
                  <p className="text-xs text-muted-foreground mt-1">with open balances</p>
                </CardContent>
              </Card>
              <Card data-testid="card-in-collections">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" /> In Collections
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold" data-testid="text-in-collections">{fmt(totals.inCollections)}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {writtenOffCount > 0 ? `${writtenOffCount} written-off excluded` : "flagged for collection"}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Bucket breakdown: chart + per-bucket totals */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Aging Buckets</CardTitle>
                  <CardDescription>Outstanding balance by age of invoice</CardDescription>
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
                placeholder="Search customer or invoice…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
                data-testid="input-search"
              />
            </div>

            {/* Customer aging matrix */}
            <Card>
              <CardHeader>
                <CardTitle>Aging by Customer</CardTitle>
                <CardDescription>Outstanding balance per customer across aging buckets</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>
                          <button
                            type="button"
                            onClick={() => toggleSort("customer")}
                            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                            data-testid="sort-customer"
                          >
                            Customer
                            <SortIcon col="customer" />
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
                        <TableHead className="text-right">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {customerRows.map((row) => {
                        const isUncollectable = uncollectableSet.has(normName(row.customerName));
                        return (
                        <TableRow key={row.customerName} className={isUncollectable ? "opacity-60" : ""} data-testid={`row-customer-${row.customerName}`}>
                          <TableCell className="font-medium">
                            <span className="flex items-center gap-2 flex-wrap">
                              {row.customerName}
                              {row.inCollections && (
                                <Badge variant="destructive" className="text-[10px]">In Collections</Badge>
                              )}
                              {isUncollectable && (
                                <Badge variant="outline" className="text-[10px] border-destructive text-destructive" data-testid={`badge-uncollectable-${row.customerName}`}>Uncollectable</Badge>
                              )}
                            </span>
                          </TableCell>
                          {BUCKETS.map((b) => (
                            <TableCell key={b.key} className="text-right tabular-nums text-muted-foreground">
                              {row.buckets[b.key] ? fmt(row.buckets[b.key]) : "—"}
                            </TableCell>
                          ))}
                          <TableCell className="text-right tabular-nums font-semibold">{fmt(row.total)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              disabled={markMutation.isPending || unmarkMutation.isPending}
                              onClick={() => toggleUncollectable(row.customerName)}
                              data-testid={`button-toggle-uncollectable-${row.customerName}`}
                            >
                              {isUncollectable ? (
                                <><RotateCcw className="w-3.5 h-3.5 mr-1" /> Restore</>
                              ) : (
                                <><Ban className="w-3.5 h-3.5 mr-1" /> Mark uncollectable</>
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                        );
                      })}
                      {customerRows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={BUCKETS.length + 3} className="text-center text-muted-foreground py-8">
                            No customers match your search.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                    {customerRows.length > 0 && (
                      <tfoot>
                        <TableRow className="border-t-2">
                          <TableCell className="font-bold">Total</TableCell>
                          {BUCKETS.map((b) => (
                            <TableCell key={b.key} className="text-right tabular-nums font-bold">
                              {fmt(customerRows.reduce((s, r) => s + r.buckets[b.key], 0))}
                            </TableCell>
                          ))}
                          <TableCell className="text-right tabular-nums font-bold">
                            {fmt(customerRows.reduce((s, r) => s + r.total, 0))}
                          </TableCell>
                          <TableCell />
                        </TableRow>
                      </tfoot>
                    )}
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Invoice detail */}
            <Card>
              <CardHeader>
                <CardTitle>Invoice Detail</CardTitle>
                <CardDescription>Every open invoice, oldest first</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Customer</TableHead>
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Invoice Date</TableHead>
                        <TableHead>Due Date</TableHead>
                        <TableHead className="text-right">Days Past Due</TableHead>
                        <TableHead>Bucket</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detailRows.map((ar) => {
                        const amt = Number(ar.amount) || 0;
                        const isCredit = amt <= 0;
                        const dpd = daysPastDue(ar.dueDate);
                        const b = BUCKETS.find((x) => x.key === bucketFor(dpd))!;
                        const isUncollectable = uncollectableSet.has(normName(ar.customerName));
                        const dimmed = ar.writtenOff || ar.inCollections || isUncollectable;
                        return (
                          <TableRow key={ar.id} className={dimmed ? "opacity-60" : ""} data-testid={`row-invoice-${ar.id}`}>
                            <TableCell className="font-medium">
                              <span className="flex items-center gap-2 flex-wrap">
                                {ar.customerName}
                                {ar.writtenOff && <Badge variant="outline" className="text-[10px]">Written Off</Badge>}
                                {ar.inCollections && <Badge variant="destructive" className="text-[10px]">In Collections</Badge>}
                                {isUncollectable && <Badge variant="outline" className="text-[10px] border-destructive text-destructive">Uncollectable</Badge>}
                                {isCredit && !ar.writtenOff && <Badge variant="secondary" className="text-[10px]">Credit</Badge>}
                              </span>
                            </TableCell>
                            <TableCell className="text-muted-foreground">{ar.invoiceNumber}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ar.invoiceDate)}</TableCell>
                            <TableCell className="text-muted-foreground">{fmtDate(ar.dueDate)}</TableCell>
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
                          <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                            No invoices match your search.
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
