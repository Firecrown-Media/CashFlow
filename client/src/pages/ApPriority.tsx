import { useMemo, useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { Flag, Trash2, AlertTriangle, AlertCircle, Ban } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { AP_PRIORITY_STATUSES, type ApVendorPriority, type ApPriorityStatus, type ApAging } from "@shared/schema";

const STATUS_META: Record<ApPriorityStatus, { label: string; className: string; icon: typeof AlertTriangle }> = {
  critical: {
    label: "Critical",
    className: "bg-destructive text-destructive-foreground hover:bg-destructive",
    icon: AlertTriangle,
  },
  moderate: {
    label: "Moderate",
    className: "bg-amber-500 text-white hover:bg-amber-500 dark:bg-amber-600 dark:hover:bg-amber-600",
    icon: AlertCircle,
  },
  services_suspended: {
    label: "Services Suspended",
    className: "bg-zinc-800 text-white hover:bg-zinc-800 dark:bg-zinc-700 dark:hover:bg-zinc-700",
    icon: Ban,
  },
};

const fmtMoney = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Mirror the server's normalizeVendorName so vendor identity matches across
// AP re-imports regardless of casing/whitespace.
const normVendor = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

interface VendorRollup {
  vendorName: string;
  outstanding: number;
  invoiceCount: number;
  oldestDueDate: Date | null;
  maxDaysPastDue: number;
}

interface InvoiceInfo {
  invoiceNumber: string;
  amount: number;
  dueDate: Date | null;
  daysPastDue: number;
}

// Sentinel value for the "entire balance / all invoices" option in the invoice
// dropdown (an empty SelectItem value is not allowed by the component).
const ALL_INVOICES = "__all__";

// A real, identifiable invoice number. Ramp uses "N/A" as a placeholder for
// bills with no invoice number, and several of those can't be told apart, so
// they can't be used to scope a flag to a single bill.
const isRealInvoice = (inv: string | null | undefined) => {
  const v = (inv ?? "").trim();
  return v !== "" && v.toLowerCase() !== "n/a";
};

export default function ApPriority() {
  const { toast } = useToast();

  const { data: priorities = [], isLoading: prioritiesLoading } = useQuery<ApVendorPriority[]>({
    queryKey: ["/api/ap-vendor-priorities"],
  });
  const { data: apAging = [] } = useQuery<ApAging[]>({
    queryKey: ["/api/ap-aging"],
  });

  const [newVendor, setNewVendor] = useState("");
  const [customVendor, setCustomVendor] = useState("");
  const [vendorMode, setVendorMode] = useState<"ap" | "custom">("ap");
  const [newStatus, setNewStatus] = useState<ApPriorityStatus>("critical");
  const [newNote, setNewNote] = useState("");
  const [newInvoice, setNewInvoice] = useState<string>(ALL_INVOICES);

  // Roll up AP aging into one row per vendor (outstanding total, invoice count,
  // oldest due date, worst days-past-due).
  const vendorRollups = useMemo(() => {
    const map = new Map<string, VendorRollup>();
    const now = Date.now();
    for (const ap of apAging) {
      const display = ap.vendorName.trim();
      if (!display) continue;
      const key = normVendor(display);
      const existing = map.get(key) ?? {
        vendorName: display,
        outstanding: 0,
        invoiceCount: 0,
        oldestDueDate: null as Date | null,
        maxDaysPastDue: 0,
      };
      existing.outstanding += Number(ap.amount) || 0;
      existing.invoiceCount += 1;
      const due = ap.dueDate ? new Date(ap.dueDate) : null;
      if (due && !isNaN(due.getTime())) {
        if (!existing.oldestDueDate || due < existing.oldestDueDate) existing.oldestDueDate = due;
        const daysPast = Math.floor((now - due.getTime()) / 86400000);
        if (daysPast > existing.maxDaysPastDue) existing.maxDaysPastDue = daysPast;
      }
      map.set(key, existing);
    }
    return map;
  }, [apAging]);

  // Per-invoice lookup keyed by normalized vendor + invoice number, so a flag
  // scoped to a single invoice can show that invoice's amount/due date/days
  // past due instead of the vendor's whole balance.
  const invoiceMap = useMemo(() => {
    const map = new Map<string, InvoiceInfo>();
    const now = Date.now();
    for (const ap of apAging) {
      const display = ap.vendorName.trim();
      const inv = (ap.invoiceNumber ?? "").trim();
      if (!display || !isRealInvoice(inv)) continue;
      const due = ap.dueDate ? new Date(ap.dueDate) : null;
      const validDue = due && !isNaN(due.getTime()) ? due : null;
      const daysPast = validDue ? Math.floor((now - validDue.getTime()) / 86400000) : 0;
      map.set(`${normVendor(display)}||${inv}`, {
        invoiceNumber: inv,
        amount: Number(ap.amount) || 0,
        dueDate: validDue,
        daysPastDue: daysPast,
      });
    }
    return map;
  }, [apAging]);

  const flaggedSet = useMemo(
    () => new Set(priorities.map((p) => normVendor(p.vendorName))),
    [priorities],
  );

  // Vendors available to flag = AP vendors not already flagged.
  const availableVendors = useMemo(() => {
    return Array.from(vendorRollups.values())
      .filter((v) => !flaggedSet.has(normVendor(v.vendorName)))
      .sort((a, b) => b.outstanding - a.outstanding);
  }, [vendorRollups, flaggedSet]);

  // Open invoices for the vendor currently selected in the flag form, so the
  // user can scope the flag to the single invoice the vendor is asking about.
  const availableInvoices = useMemo(() => {
    if (vendorMode !== "ap" || !newVendor) return [] as InvoiceInfo[];
    const key = normVendor(newVendor);
    return apAging
      .filter((ap) => normVendor(ap.vendorName) === key && isRealInvoice(ap.invoiceNumber))
      .map((ap) => invoiceMap.get(`${key}||${(ap.invoiceNumber ?? "").trim()}`))
      .filter((x): x is InvoiceInfo => Boolean(x))
      .sort((a, b) => b.daysPastDue - a.daysPastDue);
  }, [vendorMode, newVendor, apAging, invoiceMap]);

  const upsertMutation = useMutation({
    mutationFn: async (payload: { vendorName: string; status: ApPriorityStatus; note: string | null; invoiceNumber?: string | null }) => {
      return apiRequest("PUT", "/api/ap-vendor-priorities", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-vendor-priorities"] });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to save flag", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (vendorName: string) => {
      return apiRequest("DELETE", `/api/ap-vendor-priorities?vendorName=${encodeURIComponent(vendorName)}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-vendor-priorities"] });
      toast({ title: "Flag removed" });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to remove flag", variant: "destructive" });
    },
  });

  const handleFlag = () => {
    const vendorName = vendorMode === "custom" ? customVendor.trim() : newVendor;
    if (!vendorName) {
      toast({ title: "Pick a vendor", description: vendorMode === "custom" ? "Enter a vendor name to flag." : "Choose a vendor to flag.", variant: "destructive" });
      return;
    }
    if (vendorMode === "custom" && flaggedSet.has(normVendor(vendorName))) {
      toast({ title: "Already flagged", description: `${vendorName} is already on the list.`, variant: "destructive" });
      return;
    }
    const invoiceNumber = vendorMode === "ap" && newInvoice !== ALL_INVOICES ? newInvoice : null;
    upsertMutation.mutate(
      { vendorName, status: newStatus, note: newNote.trim() || null, invoiceNumber },
      {
        onSuccess: () => {
          toast({ title: "Vendor flagged", description: `${vendorName} marked ${STATUS_META[newStatus].label}.` });
          setNewVendor("");
          setCustomVendor("");
          setNewNote("");
          setNewStatus("critical");
          setNewInvoice(ALL_INVOICES);
        },
      },
    );
  };

  // Sort flagged vendors by severity, then by outstanding amount.
  const severityRank: Record<ApPriorityStatus, number> = {
    services_suspended: 0,
    critical: 1,
    moderate: 2,
  };
  const sortedPriorities = useMemo(() => {
    return [...priorities].sort((a, b) => {
      const sa = severityRank[a.status as ApPriorityStatus] ?? 99;
      const sb = severityRank[b.status as ApPriorityStatus] ?? 99;
      if (sa !== sb) return sa - sb;
      const oa = vendorRollups.get(normVendor(a.vendorName))?.outstanding ?? 0;
      const ob = vendorRollups.get(normVendor(b.vendorName))?.outstanding ?? 0;
      return ob - oa;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priorities, vendorRollups]);

  const counts = useMemo(() => {
    const c: Record<ApPriorityStatus, number> = { critical: 0, moderate: 0, services_suspended: 0 };
    for (const p of priorities) {
      if (p.status in c) c[p.status as ApPriorityStatus] += 1;
    }
    return c;
  }, [priorities]);

  const flaggedOutstanding = useMemo(
    () =>
      sortedPriorities.reduce((sum, p) => {
        if (p.invoiceNumber) {
          const inv = invoiceMap.get(`${normVendor(p.vendorName)}||${p.invoiceNumber.trim()}`);
          return sum + (inv?.amount ?? 0);
        }
        return sum + (vendorRollups.get(normVendor(p.vendorName))?.outstanding ?? 0);
      }, 0),
    [sortedPriorities, vendorRollups, invoiceMap],
  );

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 max-w-6xl">
        <div className="mb-8">
          <h2 className="text-3xl font-bold tracking-tight flex items-center gap-3">
            <Flag className="w-8 h-8" />
            AP Priority
          </h2>
          <p className="text-muted-foreground mt-1">
            Flag vendors that are reaching out about overdue invoices and track their priority status.
          </p>
        </div>

        {/* Summary cards */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-8">
          {AP_PRIORITY_STATUSES.map((s) => {
            const Meta = STATUS_META[s];
            const Icon = Meta.icon;
            return (
              <Card key={s} className="p-4">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Icon className="w-4 h-4" />
                  <span className="text-sm">{Meta.label}</span>
                </div>
                <p className="text-2xl font-bold" data-testid={`text-count-${s}`}>{counts[s]}</p>
                <p className="text-xs text-muted-foreground mt-1">flagged vendor{counts[s] === 1 ? "" : "s"}</p>
              </Card>
            );
          })}
          <Card className="p-4">
            <div className="flex items-center gap-2 text-muted-foreground mb-1">
              <AlertCircle className="w-4 h-4" />
              <span className="text-sm">Flagged AP Total</span>
            </div>
            <p className="text-2xl font-bold text-destructive" data-testid="text-flagged-total">{fmtMoney(flaggedOutstanding)}</p>
            <p className="text-xs text-muted-foreground mt-1">{priorities.length} vendor{priorities.length === 1 ? "" : "s"}</p>
          </Card>
        </div>

        {/* Flag a vendor */}
        <Card className="mb-8">
          <CardHeader>
            <CardTitle>Flag a vendor</CardTitle>
            <CardDescription>
              Pick a vendor from Accounts Payable Aging, or add a misc vendor that isn't in Ramp/AP, and set their priority status.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col gap-3 md:flex-row md:items-end">
              <div className="flex-1 min-w-0">
                <label className="text-sm font-medium mb-1 block">Vendor</label>
                <div className="flex gap-2">
                  <Select value={vendorMode} onValueChange={(v) => { setVendorMode(v as "ap" | "custom"); setNewInvoice(ALL_INVOICES); }}>
                    <SelectTrigger className="w-36 shrink-0" data-testid="select-vendor-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ap">From AP aging</SelectItem>
                      <SelectItem value="custom">Other vendor</SelectItem>
                    </SelectContent>
                  </Select>
                  {vendorMode === "custom" ? (
                    <Input
                      className="flex-1 min-w-0"
                      placeholder="Enter vendor name"
                      value={customVendor}
                      onChange={(e) => setCustomVendor(e.target.value)}
                      data-testid="input-custom-vendor"
                    />
                  ) : (
                    <Select value={newVendor} onValueChange={(v) => { setNewVendor(v); setNewInvoice(ALL_INVOICES); }}>
                      <SelectTrigger className="flex-1 min-w-0" data-testid="select-new-vendor">
                        <SelectValue placeholder={availableVendors.length ? "Select a vendor" : "All vendors are flagged"} />
                      </SelectTrigger>
                      <SelectContent>
                        {availableVendors.map((v) => (
                          <SelectItem key={v.vendorName} value={v.vendorName}>
                            {v.vendorName} — {fmtMoney(v.outstanding)} ({v.invoiceCount})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </div>
              {vendorMode === "ap" && newVendor && availableInvoices.length > 0 && (
                <div className="w-full md:w-72">
                  <label className="text-sm font-medium mb-1 block">Invoice (optional)</label>
                  <Select value={newInvoice} onValueChange={setNewInvoice}>
                    <SelectTrigger data-testid="select-new-invoice">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_INVOICES}>Entire balance ({availableInvoices.length} invoices)</SelectItem>
                      {availableInvoices.map((inv) => (
                        <SelectItem key={inv.invoiceNumber} value={inv.invoiceNumber}>
                          #{inv.invoiceNumber} — {fmtMoney(inv.amount)}
                          {inv.daysPastDue > 0 ? ` (${inv.daysPastDue}d past due)` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="w-full md:w-56">
                <label className="text-sm font-medium mb-1 block">Status</label>
                <Select value={newStatus} onValueChange={(v) => setNewStatus(v as ApPriorityStatus)}>
                  <SelectTrigger data-testid="select-new-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AP_PRIORITY_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>{STATUS_META[s].label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1 min-w-0">
                <label className="text-sm font-medium mb-1 block">Note (optional)</label>
                <Input
                  placeholder="e.g. Called about overdue invoice #1234"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  data-testid="input-new-note"
                />
              </div>
              <Button
                onClick={handleFlag}
                disabled={upsertMutation.isPending || (vendorMode === "custom" ? !customVendor.trim() : !newVendor)}
                data-testid="button-flag-vendor"
              >
                <Flag className="w-4 h-4 mr-2" />
                Flag
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Flagged vendors table */}
        <Card>
          <CardHeader>
            <CardTitle>Flagged vendors</CardTitle>
            <CardDescription>Vendors flagged by the AP team, sorted by priority.</CardDescription>
          </CardHeader>
          <CardContent>
            {prioritiesLoading ? (
              <p className="text-sm text-muted-foreground py-8 text-center">Loading…</p>
            ) : sortedPriorities.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center" data-testid="text-empty-priorities">
                No vendors flagged yet. Use the form above to flag a vendor.
              </p>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Vendor</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                      <TableHead className="text-right">Invoices</TableHead>
                      <TableHead className="text-right">Days Past Due</TableHead>
                      <TableHead>Note</TableHead>
                      <TableHead className="w-12"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedPriorities.map((p) => {
                      const rollup = vendorRollups.get(normVendor(p.vendorName));
                      const invoice = p.invoiceNumber
                        ? invoiceMap.get(`${normVendor(p.vendorName)}||${p.invoiceNumber.trim()}`)
                        : undefined;
                      // When a flag is scoped to one invoice, show that invoice's
                      // amount/days-past-due instead of the vendor's whole balance.
                      const amount = p.invoiceNumber ? invoice?.amount : rollup?.outstanding;
                      const daysPastDue = p.invoiceNumber ? invoice?.daysPastDue : rollup?.maxDaysPastDue;
                      const invoiceCount = p.invoiceNumber ? (invoice ? 1 : 0) : rollup?.invoiceCount;
                      return (
                        <TableRow key={p.id} data-testid={`row-priority-${p.id}`}>
                          <TableCell className="font-medium" data-testid={`text-vendor-${p.id}`}>
                            {p.vendorName}
                            {p.invoiceNumber && (
                              <span className="ml-2 text-xs font-normal text-muted-foreground" data-testid={`text-invoice-${p.id}`}>
                                Invoice #{p.invoiceNumber}
                                {!invoice && " (closed)"}
                              </span>
                            )}
                            {!rollup && !p.invoiceNumber && (
                              <span className="ml-2 text-xs text-muted-foreground font-normal" data-testid={`text-not-in-ap-${p.id}`}>Not in AP</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Select
                              value={p.status}
                              onValueChange={(v) =>
                                upsertMutation.mutate(
                                  { vendorName: p.vendorName, status: v as ApPriorityStatus, note: p.note ?? null, invoiceNumber: p.invoiceNumber ?? null },
                                  { onSuccess: () => toast({ title: "Status updated" }) },
                                )
                              }
                            >
                              <SelectTrigger className="w-44 h-8" data-testid={`select-status-${p.id}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {AP_PRIORITY_STATUSES.map((s) => (
                                  <SelectItem key={s} value={s}>{STATUS_META[s].label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="text-right font-mono">
                            {amount != null ? fmtMoney(amount) : "—"}
                          </TableCell>
                          <TableCell className="text-right">{invoiceCount ?? "—"}</TableCell>
                          <TableCell className="text-right">
                            {daysPastDue != null && daysPastDue > 0 ? (
                              <span className="text-destructive font-medium">{daysPastDue}d</span>
                            ) : (
                              "—"
                            )}
                          </TableCell>
                          <TableCell className="max-w-xs">
                            <Input
                              defaultValue={p.note ?? ""}
                              placeholder="Add a note…"
                              className="h-8"
                              data-testid={`input-note-${p.id}`}
                              onBlur={(e) => {
                                const val = e.target.value.trim() || null;
                                if (val !== (p.note ?? null)) {
                                  upsertMutation.mutate({ vendorName: p.vendorName, status: p.status as ApPriorityStatus, note: val, invoiceNumber: p.invoiceNumber ?? null });
                                }
                              }}
                            />
                          </TableCell>
                          <TableCell>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => deleteMutation.mutate(p.vendorName)}
                              data-testid={`button-remove-${p.id}`}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
