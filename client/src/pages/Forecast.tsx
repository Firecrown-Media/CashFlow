import { useState, useMemo, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { format, addDays, startOfMonth } from "date-fns";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceLine } from "recharts";
import { Upload, Trash2, TrendingUp, DollarSign, ArrowLeft, Edit2, Check, X, FileSpreadsheet, CalendarDays, BarChart3, Plus, Search, Filter, ArrowUpDown, ArrowUp, ArrowDown, RefreshCw, ChevronDown, ChevronRight, CalendarClock, CreditCard as CreditCardIcon, CheckCircle2, Undo2, Landmark, ShieldAlert, Pencil, HandCoins } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Link } from "wouter";
import { useCategories } from "@/hooks/use-categories";
import type { ApAging, ArAging, ArUncollectableCustomer, ApPaidBill, ApPartialPayment, ApMustPayBill, MustPayLabel, MustPayCategory, BankBalance, ArCustomerHistory, ManualOutflow, MonthlyForecast, ApInstallment, CreditCard, CreditCardPayment, ExpectedBilling, BillingCollectionRate, Entity as EntityRow, ArCustomerEntity } from "@shared/schema";
import { isExcludedArPub, isMotionMuseumCategory, MOTION_MUSEUM_CATEGORY, billFirstSeenKey } from "@shared/schema";

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

// Parse a stored date (e.g. "2026-06-21T00:00:00.000Z") as a plain LOCAL
// calendar date at midnight. Timestamps come back as midnight UTC, which in
// timezones behind UTC is the previous evening — shifting a Sunday item onto
// Saturday and making weekly/monthly buckets disagree at month boundaries.
function parseLocalDate(value: string | Date): Date {
  const s = value instanceof Date ? value.toISOString() : String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(s);
}

// Sunday-based week start as "YYYY-MM-DD" — matches how the weekly cash-flow
// view buckets events (getDay()-based Sunday start), so typed weekly amounts
// land in the same period as the invoice/manual events.
function weekStartKey(d: Date): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - x.getDay());
  const y = x.getFullYear();
  const mo = String(x.getMonth() + 1).padStart(2, "0");
  const day = String(x.getDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

// Turn an Excel column header into a week-start "YYYY-MM-DD" (the Sunday of that
// week), or null if it can't be read as a date. Accepts 2026-09-07, 9/7/2026,
// 9/7/26, "Sep 7 2026" / "September 7, 2026", and an optional "week of" prefix.
// Build a Date only if the parts form a real calendar date (rejects overflow
// like 2/31, which JS would otherwise roll forward into March).
function strictDate(year: number, monthIndex: number, day: number): Date | null {
  const d = new Date(year, monthIndex, day);
  if (isNaN(d.getTime())) return null;
  if (d.getFullYear() !== year || d.getMonth() !== monthIndex || d.getDate() !== day) return null;
  return d;
}

function parseWeekHeader(raw: string): string | null {
  let h = (raw || "").trim();
  if (!h) return null;
  h = h.replace(/^(week\s*of|week|wk)\.?\s*/i, "").trim();
  let m = h.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/); // 2026-09-07
  if (m) { const d = strictDate(+m[1], +m[2] - 1, +m[3]); return d ? weekStartKey(d) : null; }
  m = h.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/); // 9/7/2026 or 9/7/26
  if (m) { let yr = +m[3]; if (yr < 100) yr += 2000; const d = strictDate(yr, +m[1] - 1, +m[2]); return d ? weekStartKey(d) : null; }
  m = h.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*'?(\d{2,4})$/); // Sep 7 2026 / September 7, 2026
  if (m) {
    const mon = MONTH_NAMES[m[1].toLowerCase()];
    if (mon) { let yr = +m[3]; if (yr < 100) yr += 2000; const d = strictDate(yr, mon - 1, +m[2]); return d ? weekStartKey(d) : null; }
  }
  return null;
}

// True only for a real "YYYY-MM-DD" calendar date. Used to ignore any stale
// legacy "YYYY-MM" rows so they can't create malformed forecast periods.
function isWeekKey(s: string): boolean {
  const m = (s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  return strictDate(+m[1], +m[2] - 1, +m[3]) !== null;
}

// Normalize a vendor name for matching (lowercase, trim, collapse whitespace).
// Mirrors the backend normalizeVendorName so payment-plan lookups line up.
function normalizeVendorKey(name: string): string {
  return (name || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Parse a cell value into a signed number. Supports $, commas, and (parentheses) = negative.
function parseAmountCell(raw: string): number | null {
  const c = (raw || "").trim();
  if (!c) return null;
  const negative = /^\(.*\)$/.test(c);
  const cleaned = c.replace(/[(),$\s]/g, "");
  if (cleaned === "" || cleaned === "-") return null;
  const n = parseFloat(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

// Inline category picker: a dropdown of existing categories with an "+ Add new…"
// option that swaps to a small text input. Used for AP rows (single + bulk) and
// manual forecast items so categories stay consistent across the app.
function CategorySelect({
  value,
  onChange,
  options,
  allowClear = false,
  placeholder = "Select category",
  className = "h-8 w-40",
  testid,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  options: string[];
  allowClear?: boolean;
  placeholder?: string;
  className?: string;
  testid?: string;
}) {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const commit = () => {
    const n = newName.trim();
    if (n) onChange(n);
    setAdding(false);
    setNewName("");
  };
  if (adding) {
    return (
      <div className="flex items-center gap-1">
        <Input
          autoFocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New category"
          className={className}
          data-testid={testid ? `${testid}-new` : undefined}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") { setAdding(false); setNewName(""); }
          }}
        />
        <Button size="icon" className="h-8 w-8" onClick={commit} data-testid={testid ? `${testid}-new-save` : undefined}>
          <Check className="w-3 h-3" />
        </Button>
        <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => { setAdding(false); setNewName(""); }}>
          <X className="w-3 h-3" />
        </Button>
      </div>
    );
  }
  return (
    <Select
      value={value ?? ""}
      onValueChange={(v) => {
        if (v === "__new__") { setAdding(true); setNewName(""); return; }
        if (v === "__none__") { onChange(null); return; }
        onChange(v);
      }}
    >
      <SelectTrigger className={className} data-testid={testid}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {allowClear && <SelectItem value="__none__">— None —</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o} value={o}>{o}</SelectItem>
        ))}
        <SelectItem value="__new__">+ Add new…</SelectItem>
      </SelectContent>
    </Select>
  );
}

export default function Forecast({ mustPayView = false }: { mustPayView?: boolean } = {}) {
  const { toast } = useToast();
  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceInput, setBalanceInput] = useState("");
  // Per-entity balance editing (entityId being edited; 0 = default entity's legacy row)
  const [editingEntityBalanceId, setEditingEntityBalanceId] = useState<number | null>(null);
  const [entityBalanceInput, setEntityBalanceInput] = useState("");
  // Manual item entity assignment ("" = default entity)
  const [outflowEntityId, setOutflowEntityId] = useState<string>("");
  const [outflowTransferTo, setOutflowTransferTo] = useState<string>("");
  // Expected billing entity ("" = default)
  const [billingEntityId, setBillingEntityId] = useState<string>("");
  // New entity name (entities management card)
  const [newEntityName, setNewEntityName] = useState("");
  const [editingApId, setEditingApId] = useState<number | null>(null);
  const [overrideDateInput, setOverrideDateInput] = useState("");
  const [editingCategoryApId, setEditingCategoryApId] = useState<number | null>(null);
  const [categoryInput, setCategoryInput] = useState("");
  const [planAp, setPlanAp] = useState<ApAging | null>(null);
  const [planRows, setPlanRows] = useState<Array<{ payDate: string; amount: string }>>([]);
  const [splitCount, setSplitCount] = useState("4");
  const [splitFrequency, setSplitFrequency] = useState<"weekly" | "biweekly" | "monthly">("weekly");
  const [splitStartDate, setSplitStartDate] = useState("");
  const [viewMode, setViewMode] = useState<"weekly" | "monthly">("monthly");
  const [chart12Weeks, setChart12Weeks] = useState(false);
  const [showBeyond2026, setShowBeyond2026] = useState(mustPayView);
  const [billingMonthInput, setBillingMonthInput] = useState("");
  const [billingAmountInput, setBillingAmountInput] = useState("");
  const [rateDraft, setRateDraft] = useState<Record<number, string>>({});
  const [ratesDirty, setRatesDirty] = useState(false);
  const [apFilterVendor, setApFilterVendor] = useState("");
  const [apFilterCategory, setApFilterCategory] = useState("");
  const [breakdownVendor, setBreakdownVendor] = useState("");
  const [selectedApIds, setSelectedApIds] = useState<Set<number>>(new Set());
  const [bulkDateInput, setBulkDateInput] = useState("");
  const [showBulkDatePicker, setShowBulkDatePicker] = useState(false);
  const [bulkCategoryInput, setBulkCategoryInput] = useState("");
  const [showBulkCategoryPicker, setShowBulkCategoryPicker] = useState(false);
  const [bulkCardInput, setBulkCardInput] = useState("");
  const [showBulkCardPicker, setShowBulkCardPicker] = useState(false);
  const [museumMoveConfirm, setMuseumMoveConfirm] = useState<{ ids: number[]; extraCount: number; vendors: string[] } | null>(null);
  const [editingMpInflow, setEditingMpInflow] = useState(false);
  const [mpInflowInput, setMpInflowInput] = useState("");
  const [editingMpWeek, setEditingMpWeek] = useState<string | null>(null);
  const [mpWeekInput, setMpWeekInput] = useState("");
  const [mpDrillIndex, setMpDrillIndex] = useState<number | null>(null);
  const [mpDrillSortByName, setMpDrillSortByName] = useState<"asc" | "desc" | null>(null);
  const BREAKDOWN_SECTIONS = ["inflows", "outflows", "manualIn", "ap"] as const;
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  // Collapsible section cards below the Forecast Breakdown table
  const SECTION_CARDS = ["entities", "billings", "excel", "cards", "new-bills", "ap-aging", "manual", "typed", "plug-recon", "ar-aging", "history"] as const;
  const [collapsedCards, setCollapsedCards] = useState<Set<string>>(new Set(SECTION_CARDS));
  const allCardsCollapsed = collapsedCards.size >= SECTION_CARDS.length;
  const toggleCard = (id: string) => setCollapsedCards((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const sectionCardCls = (id: string) => collapsedCards.has(id) ? "p-6 [&>*:not(:first-child)]:hidden" : "p-6";
  const CardChevron = ({ id }: { id: string }) => (
    <button
      type="button"
      onClick={() => toggleCard(id)}
      className="inline-flex items-center align-middle mr-1.5 hover:opacity-70"
      aria-label={collapsedCards.has(id) ? "Expand section" : "Collapse section"}
      data-testid={`button-collapse-card-${id}`}
    >
      {collapsedCards.has(id) ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
    </button>
  );
  const toggleSection = (key: string) =>
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const [drilldownCategory, setDrilldownCategory] = useState<string | null>(null);
  const [drilldownPeriodIndex, setDrilldownPeriodIndex] = useState<number | null>(null);
  const [drilldownType, setDrilldownType] = useState<"ap" | "ar">("ap");
  const [drilldownEditId, setDrilldownEditId] = useState<number | null>(null);
  const [drilldownDateInput, setDrilldownDateInput] = useState("");
  const [drilldownSortKey, setDrilldownSortKey] = useState<string | null>(null);
  const [deleteForecastTarget, setDeleteForecastTarget] = useState<{ label: string; from: string; to: string; periodLabel: string } | null>(null);
  const [drilldownSortDir, setDrilldownSortDir] = useState<"asc" | "desc">("asc");
  const toggleDrilldownSort = (key: string) => {
    if (drilldownSortKey === key) {
      setDrilldownSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setDrilldownSortKey(key);
      setDrilldownSortDir("asc");
    }
  };
  const renderSortHead = (key: string, label: string, align?: "right") => {
    const Icon = drilldownSortKey !== key ? ArrowUpDown : drilldownSortDir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead className={align === "right" ? "text-right" : undefined}>
        <button
          type="button"
          onClick={() => toggleDrilldownSort(key)}
          className={`inline-flex items-center gap-1 hover:text-foreground ${align === "right" ? "ml-auto" : ""} ${drilldownSortKey === key ? "text-foreground font-medium" : ""}`}
          data-testid={`sort-drilldown-${key}`}
        >
          {label}
          <Icon className="w-3 h-3" />
        </button>
      </TableHead>
    );
  };
  const [apSortField, setApSortField] = useState<"vendorName" | "invoiceNumber" | "category" | "invoiceDate" | "dueDate" | "amount" | "overridePayDate" | null>(null);
  const [apSortDirection, setApSortDirection] = useState<"asc" | "desc">("asc");
  const [showAddOutflow, setShowAddOutflow] = useState(false);
  const [editingOutflowId, setEditingOutflowId] = useState<number | null>(null);
  const [outflowName, setOutflowName] = useState("");
  const [outflowAmount, setOutflowAmount] = useState("");
  const [outflowDirection, setOutflowDirection] = useState<"inflow" | "outflow">("outflow");
  const [outflowCategory, setOutflowCategory] = useState("");
  const [outflowFrequency, setOutflowFrequency] = useState("once");
  const [outflowMustPay, setOutflowMustPay] = useState(false);
  const [outflowStartDate, setOutflowStartDate] = useState("");
  const [outflowEndDate, setOutflowEndDate] = useState("");
  // Typed by-period forecast grid
  const [showGrid, setShowGrid] = useState(false);
  const [gridDirections, setGridDirections] = useState<Record<string, "inflow" | "outflow">>({});
  const [gridValues, setGridValues] = useState<Record<string, string>>({});
  const apFileRef = useRef<HTMLInputElement>(null);
  const arFileRef = useRef<HTMLInputElement>(null);
  const historyFileRef = useRef<HTMLInputElement>(null);
  const [showForecastImport, setShowForecastImport] = useState(false);
  const [forecastPasteText, setForecastPasteText] = useState("");
  const [forecastImportMode, setForecastImportMode] = useState<"sign" | "outflows" | "inflows">("sign");
  const [forecastImportMerge, setForecastImportMerge] = useState(false);
  // Credit card management
  const [newCardName, setNewCardName] = useState("");
  const [newCardLimit, setNewCardLimit] = useState("");
  const [newCardBalance, setNewCardBalance] = useState("");
  const [editingCardId, setEditingCardId] = useState<number | null>(null);
  const [editCardName, setEditCardName] = useState("");
  const [editCardLimit, setEditCardLimit] = useState("");
  const [editCardBalance, setEditCardBalance] = useState("");
  const [editCardEntityId, setEditCardEntityId] = useState<string>("");
  const [timelineCardId, setTimelineCardId] = useState<number | null>(null);
  const [newPaymentDate, setNewPaymentDate] = useState("");
  const [newPaymentAmount, setNewPaymentAmount] = useState("");
  const [newPaymentNote, setNewPaymentNote] = useState("");
  const [newPaymentMustPay, setNewPaymentMustPay] = useState(false);

  // ----- Entities (per-entity cash tracking) -----
  const [entityFilter, setEntityFilter] = useState<"all" | number>("all");

  const { data: entitiesData = [] } = useQuery<EntityRow[]>({
    queryKey: ["/api/entities"],
  });

  const { data: arCustomerEntitiesData = [] } = useQuery<ArCustomerEntity[]>({
    queryKey: ["/api/ar-customer-entities"],
  });

  const { data: bankBalancesData = [] } = useQuery<BankBalance[]>({
    queryKey: ["/api/bank-balances"],
  });

  const defaultEntityId = useMemo(
    () => entitiesData.find(e => e.isDefault)?.id ?? entitiesData[0]?.id ?? 0,
    [entitiesData],
  );
  const activeEntities = useMemo(
    () => entitiesData.filter(e => e.active).sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name)),
    [entitiesData],
  );
  const entityNameById = useMemo(() => new Map(entitiesData.map(e => [e.id, e.name])), [entitiesData]);
  // Rows saved before entities existed carry null/0 — they belong to the default entity.
  const resolveEntityId = (id: number | null | undefined) => (id == null || id === 0 ? defaultEntityId : id);
  const entityMatches = (id: number | null | undefined) => entityFilter === "all" || resolveEntityId(id) === entityFilter;
  // Server stores "default scope" as entity 0 for typed forecasts / billings / balances.
  const entityScopeForWrite = entityFilter === "all" || entityFilter === defaultEntityId ? 0 : entityFilter;
  // With multiple entities, typed-forecast writes from the "All entities" view
  // would silently land on the default entity — require picking one entity first.
  const typedWritesLocked = entityFilter === "all" && entitiesData.length > 1;
  const entityLabel = entityFilter === "all" ? "All entities" : (entityNameById.get(entityFilter) || "Entity");

  // Back-compat single balance object: sum of the balances in the current view.
  const bankBalanceData = useMemo<BankBalance | undefined>(() => {
    const rows = bankBalancesData.filter(b => entityMatches(b.entityId));
    if (rows.length === 0) return undefined;
    const total = rows.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const latest = rows.reduce<string | Date | null>((d, b) => {
      if (!b.updatedAt) return d;
      return !d || new Date(b.updatedAt) > new Date(d) ? b.updatedAt : d;
    }, null);
    return { id: 0, entityId: 0, amount: String(total), updatedAt: (latest ?? new Date()) as any };
  }, [bankBalancesData, entityFilter, defaultEntityId]);

  const { data: mustPaySettingsData } = useQuery<{ id: number; weeklyInflow: string }>({
    queryKey: ["/api/must-pay-settings"],
    enabled: mustPayView,
  });

  const { data: mustPayWeekInflowsData = [] } = useQuery<Array<{ id: number; weekStart: string; amount: string }>>({
    queryKey: ["/api/must-pay-week-inflows"],
    enabled: mustPayView,
  });

  const { data: creditCardsAll = [] } = useQuery<CreditCard[]>({
    queryKey: ["/api/credit-cards"],
  });

  const { data: apAgingAll = [] } = useQuery<ApAging[]>({
    queryKey: ["/api/ap-aging"],
  });

  const { data: arAgingAll = [] } = useQuery<ArAging[]>({
    queryKey: ["/api/ar-aging"],
  });

  // Entity-filtered shadows: downstream code keeps the original names, so the
  // whole forecast automatically scopes to the selected entity ("all" = everything).
  const creditCardsData = useMemo(
    () => creditCardsAll.filter(c => entityMatches(c.entityId)),
    [creditCardsAll, entityFilter, defaultEntityId],
  );
  const apAgingData = useMemo(
    () => apAgingAll.filter(ap => entityMatches(ap.entityId)),
    [apAgingAll, entityFilter, defaultEntityId],
  );
  // AR rows belong to entities via a persistent customer->entity mapping
  // (survives re-imports). Unmapped customers belong to the default entity.
  const arCustomerEntityMap = useMemo(() => {
    const m = new Map<string, number>();
    arCustomerEntitiesData.forEach(r => m.set(normalizeVendorKey(r.customerName), r.entityId));
    return m;
  }, [arCustomerEntitiesData]);
  const arAgingData = useMemo(
    () => arAgingAll.filter(ar => entityMatches(arCustomerEntityMap.get(normalizeVendorKey(ar.customerName)) ?? null)),
    [arAgingAll, arCustomerEntityMap, entityFilter, defaultEntityId],
  );

  const { data: customerHistory = [] } = useQuery<ArCustomerHistory[]>({
    queryKey: ["/api/ar-customer-history"],
  });

  const { data: uncollectableCustomers = [] } = useQuery<ArUncollectableCustomer[]>({
    queryKey: ["/api/ar-uncollectable"],
  });

  // Normalized set of customer names flagged uncollectable. Their open invoices
  // are excluded from projected AR inflows (the money is still owed, just not
  // expected to be collected).
  const uncollectableSet = useMemo(
    () => new Set(uncollectableCustomers.map((c) => normalizeVendorKey(c.customerName))),
    [uncollectableCustomers],
  );

  const { data: paidBills = [] } = useQuery<ApPaidBill[]>({
    queryKey: ["/api/ap-paid"],
  });

  // Normalized set of bills manually marked as paid (vendor + invoice number).
  // Paid bills are excluded from the cash forecast AP outflows.
  const paidSet = useMemo(
    () => new Set(paidBills.map((p) => `${normalizeVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`)),
    [paidBills],
  );

  const markPaidMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      await apiRequest("POST", "/api/ap-paid", { vendorName, invoiceNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-paid"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to mark bill paid", description: error.message, variant: "destructive" });
    },
  });

  const unmarkPaidMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      await apiRequest("DELETE", "/api/ap-paid", { vendorName, invoiceNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-paid"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to unmark bill", description: error.message, variant: "destructive" });
    },
  });

  const togglePaid = (vendorName: string, invoiceNumber: string) => {
    const key = `${normalizeVendorKey(vendorName)}||${invoiceNumber.trim()}`;
    if (paidSet.has(key)) unmarkPaidMutation.mutate({ vendorName, invoiceNumber });
    else markPaidMutation.mutate({ vendorName, invoiceNumber });
  };

  // Cumulative partial payments per bill (vendor + invoice, normalized).
  // Remaining balance = bill amount - paid so far; that's what the forecast
  // and AP totals use.
  const { data: partialPayments = [] } = useQuery<ApPartialPayment[]>({
    queryKey: ["/api/ap-partial"],
  });
  const partialMap = useMemo(() => {
    const m = new Map<string, number>();
    partialPayments.forEach((p) =>
      m.set(`${normalizeVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`, Number(p.amountPaid) || 0),
    );
    return m;
  }, [partialPayments]);
  const partialPaidFor = (vendorName: string, invoiceNumber: string) =>
    partialMap.get(`${normalizeVendorKey(vendorName)}||${invoiceNumber.trim()}`) || 0;
  const remainingFor = (ap: { vendorName: string; invoiceNumber: string; amount: string | number }) =>
    Math.max(0, Math.round((Number(ap.amount) - partialPaidFor(ap.vendorName, ap.invoiceNumber)) * 100) / 100);

  // New-bill review: when each bill was first imported + last "mark reviewed".
  const { data: billReviewData } = useQuery<{
    firstSeen: Array<{ id: number; billKey: string; firstSeenAt: string }>;
    lastReviewedAt: string | null;
  }>({
    queryKey: ["/api/ap-aging/first-seen"],
  });
  const firstSeenMap = useMemo(() => {
    const m = new Map<string, Date>();
    (billReviewData?.firstSeen ?? []).forEach((r) => m.set(r.billKey, new Date(r.firstSeenAt)));
    return m;
  }, [billReviewData]);
  // Bills that appeared since the user last marked bills reviewed. If they've
  // never marked reviewed, everything counts as new until the first click.
  const [newBillsSortVendor, setNewBillsSortVendor] = useState<"asc" | "desc" | null>(null);
  const newBills = useMemo(() => {
    const lastReviewed = billReviewData?.lastReviewedAt ? new Date(billReviewData.lastReviewedAt) : null;
    const rows = apAgingData
      .filter((ap) => !paidSet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`))
      .map((ap) => ({ ap, firstSeen: firstSeenMap.get(billFirstSeenKey(ap.vendorName, ap.invoiceNumber, ap.invoiceDate, ap.dueDate)) ?? null }))
      .filter(({ firstSeen }) => firstSeen != null && (!lastReviewed || firstSeen > lastReviewed));
    if (newBillsSortVendor) {
      rows.sort((a, b) => {
        const cmp = a.ap.vendorName.localeCompare(b.ap.vendorName, undefined, { sensitivity: "base" });
        return (newBillsSortVendor === "asc" ? cmp : -cmp) || (b.firstSeen!.getTime() - a.firstSeen!.getTime());
      });
    } else {
      rows.sort((a, b) => (b.firstSeen!.getTime() - a.firstSeen!.getTime()) || (Number(b.ap.amount) - Number(a.ap.amount)));
    }
    return rows;
  }, [apAgingData, paidSet, firstSeenMap, billReviewData, newBillsSortVendor]);
  const markReviewedMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/ap-aging/mark-reviewed");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging/first-seen"] });
      toast({ title: "Bills reviewed", description: "New bills will accumulate from now until your next review." });
    },
    onError: (error: any) => {
      toast({ title: "Failed to mark reviewed", description: error.message, variant: "destructive" });
    },
  });

  // Inline plug editing on the Plug vs. Actuals panel.
  const [plugEdit, setPlugEdit] = useState<{ week: string; label: string; value: string } | null>(null);
  // Drill-down into the actual bills behind a Plug vs. Actuals row.
  const [plugDrill, setPlugDrill] = useState<{ week: string; label: string; apIds: number[] } | null>(null);
  const savePlugMutation = useMutation({
    mutationFn: async ({ week, label, amount }: { week: string; label: string; amount: number }) => {
      await apiRequest("POST", "/api/monthly-forecasts/bulk", {
        forecasts: [{ month: week, label, amount: String(-Math.abs(amount)) }],
        mode: "merge",
        entityId: entityScopeForWrite,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      setPlugEdit(null);
      toast({ title: "Plug updated", description: "The forecast projection has been updated." });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update plug", description: error.message, variant: "destructive" });
    },
  });
  const clearPlugMutation = useMutation({
    mutationFn: async ({ week, label }: { week: string; label: string }) => {
      await apiRequest("DELETE", "/api/monthly-forecasts/by-label", { label, from: week, to: week, entityId: entityScopeForWrite });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      setPlugEdit(null);
      toast({ title: "Plug cleared", description: "That week's plug was removed from the forecast." });
    },
    onError: (error: any) => {
      toast({ title: "Failed to clear plug", description: error.message, variant: "destructive" });
    },
  });

  // Partial-payment dialog state
  const [partialDialogBill, setPartialDialogBill] = useState<ApAging | null>(null);
  const [partialAmountInput, setPartialAmountInput] = useState("");

  const applyPartialMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber, amount }: { vendorName: string; invoiceNumber: string; amount: number }) => {
      await apiRequest("POST", "/api/ap-partial", { vendorName, invoiceNumber, amount });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-partial"] });
      setPartialDialogBill(null);
      setPartialAmountInput("");
      toast({ title: "Partial payment applied" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to apply partial payment", description: error.message, variant: "destructive" });
    },
  });

  const clearPartialMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      await apiRequest("DELETE", "/api/ap-partial", { vendorName, invoiceNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-partial"] });
      setPartialDialogBill(null);
      setPartialAmountInput("");
      toast({ title: "Partial payments cleared" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to clear partial payments", description: error.message, variant: "destructive" });
    },
  });

  const { data: mustPayBills = [] } = useQuery<ApMustPayBill[]>({
    queryKey: ["/api/ap-must-pay"],
  });

  // Normalized set of bills flagged as "must pay" (vendor + invoice number).
  // Must-pay outflows drive the second, must-pay-only ending balance.
  const mustPaySet = useMemo(
    () => new Set(mustPayBills.map((p) => `${normalizeVendorKey(p.vendorName)}||${p.invoiceNumber.trim()}`)),
    [mustPayBills],
  );

  const markMustPayMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      await apiRequest("POST", "/api/ap-must-pay", { vendorName, invoiceNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-must-pay"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to flag bill as must-pay", description: error.message, variant: "destructive" });
    },
  });

  const unmarkMustPayMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      await apiRequest("DELETE", "/api/ap-must-pay", { vendorName, invoiceNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-must-pay"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to unflag bill", description: error.message, variant: "destructive" });
    },
  });

  const toggleMustPay = (vendorName: string, invoiceNumber: string) => {
    const key = `${normalizeVendorKey(vendorName)}||${invoiceNumber.trim()}`;
    if (mustPaySet.has(key)) unmarkMustPayMutation.mutate({ vendorName, invoiceNumber });
    else markMustPayMutation.mutate({ vendorName, invoiceNumber });
  };

  const { data: mustPayLabelsData = [] } = useQuery<MustPayLabel[]>({
    queryKey: ["/api/must-pay-labels"],
  });

  // Normalized set of typed-forecast outflow labels flagged as must-pay
  // (e.g. Payroll rows imported from Excel).
  const mustPayLabelSet = useMemo(
    () => new Set(mustPayLabelsData.map((l) => normalizeVendorKey(l.label))),
    [mustPayLabelsData],
  );

  const toggleMustPayLabelMutation = useMutation({
    mutationFn: async ({ label, flagged }: { label: string; flagged: boolean }) => {
      if (flagged) await apiRequest("DELETE", "/api/must-pay-labels", { label });
      else await apiRequest("POST", "/api/must-pay-labels", { label });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/must-pay-labels"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update must-pay flag", description: error.message, variant: "destructive" });
    },
  });

  const toggleMustPayLabel = (label: string) => {
    toggleMustPayLabelMutation.mutate({ label, flagged: mustPayLabelSet.has(normalizeVendorKey(label)) });
  };

  const { data: mustPayCategoriesData = [] } = useQuery<MustPayCategory[]>({
    queryKey: ["/api/must-pay-categories"],
  });

  // Normalized set of whole categories flagged as must-pay (e.g. Payroll).
  // Every outflow in a flagged category counts as must-pay automatically.
  const mustPayCategorySet = useMemo(
    () => new Set(mustPayCategoriesData.map((c) => normalizeVendorKey(c.categoryName))),
    [mustPayCategoriesData],
  );

  const toggleMustPayCategoryMutation = useMutation({
    mutationFn: async ({ categoryName, flagged }: { categoryName: string; flagged: boolean }) => {
      if (flagged) await apiRequest("DELETE", "/api/must-pay-categories", { categoryName });
      else await apiRequest("POST", "/api/must-pay-categories", { categoryName });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/must-pay-categories"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update must-pay category", description: error.message, variant: "destructive" });
    },
  });

  const toggleMustPayCategory = (categoryName: string) => {
    toggleMustPayCategoryMutation.mutate({ categoryName, flagged: mustPayCategorySet.has(normalizeVendorKey(categoryName)) });
  };

  const { data: manualOutflowsAll = [] } = useQuery<ManualOutflow[]>({
    queryKey: ["/api/manual-outflows"],
  });

  // A manual item is visible when its owning entity matches, or — for
  // intercompany transfers — when the receiving entity matches (the receiver
  // sees it as an inflow leg in the forecast).
  const manualOutflowsData = useMemo(
    () => manualOutflowsAll.filter(m =>
      entityMatches(m.entityId) || (m.transferToEntityId != null && entityMatches(m.transferToEntityId)),
    ),
    [manualOutflowsAll, entityFilter, defaultEntityId],
  );

  const { data: monthlyForecastsAll = [] } = useQuery<MonthlyForecast[]>({
    queryKey: ["/api/monthly-forecasts"],
  });

  const monthlyForecastsData = useMemo(
    () => monthlyForecastsAll.filter(f => entityMatches(f.entityId)),
    [monthlyForecastsAll, entityFilter, defaultEntityId],
  );

  const { data: apInstallmentsData = [] } = useQuery<ApInstallment[]>({
    queryKey: ["/api/ap-installments"],
  });

  const { data: expectedBillingsAll = [] } = useQuery<ExpectedBilling[]>({
    queryKey: ["/api/expected-billings"],
  });

  const expectedBillingsData = useMemo(
    () => expectedBillingsAll.filter(b => entityMatches(b.entityId)),
    [expectedBillingsAll, entityFilter, defaultEntityId],
  );

  const { data: collectionRatesData = [] } = useQuery<BillingCollectionRate[]>({
    queryKey: ["/api/collection-rates"],
  });

  const { data: creditCardPaymentsAll = [] } = useQuery<CreditCardPayment[]>({
    queryKey: ["/api/credit-card-payments"],
  });

  // Card paydowns follow their card's entity.
  const creditCardPaymentsData = useMemo(() => {
    if (entityFilter === "all") return creditCardPaymentsAll;
    const cardIds = new Set(creditCardsData.map(c => c.id));
    return creditCardPaymentsAll.filter(p => cardIds.has(p.creditCardId));
  }, [creditCardPaymentsAll, creditCardsData, entityFilter]);

  const { data: categoriesData = [] } = useCategories();

  // Group scheduled card paydowns by credit card id for the limit timeline.
  const paymentsByCard = useMemo(() => {
    const map = new Map<number, CreditCardPayment[]>();
    creditCardPaymentsData.forEach(p => {
      const arr = map.get(p.creditCardId) || [];
      arr.push(p);
      map.set(p.creditCardId, arr);
    });
    return map;
  }, [creditCardPaymentsData]);

  // Group installments by invoice (normalized vendor + invoice number) so the
  // forecast and AP table can look up a bill's payment plan quickly.
  const installmentsByInvoice = useMemo(() => {
    const map = new Map<string, ApInstallment[]>();
    apInstallmentsData.forEach(inst => {
      const key = `${normalizeVendorKey(inst.vendorName)}||${inst.invoiceNumber.trim()}`;
      const arr = map.get(key) || [];
      arr.push(inst);
      map.set(key, arr);
    });
    return map;
  }, [apInstallmentsData]);

  const saveForecastMutation = useMutation({
    mutationFn: async (args: { forecasts: { month: string; label: string; amount: number }[]; mode: "replace" | "merge" }) => {
      const res = await apiRequest("POST", "/api/monthly-forecasts/bulk", { forecasts: args.forecasts, mode: args.mode, entityId: entityScopeForWrite });
      return res.json();
    },
    onSuccess: (data: MonthlyForecast[]) => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      setShowForecastImport(false);
      setForecastPasteText("");
      setViewMode("weekly");
      toast({ title: "Forecast imported", description: `Forecast now has ${data.length} values. Switched to weekly view.` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to import forecast", description: error.message, variant: "destructive" });
    },
  });

  const saveBillingMutation = useMutation({
    mutationFn: async (args: { month: string; amount: string }) => {
      const billingEnt = billingEntityId ? parseInt(billingEntityId) : 0;
      const res = await apiRequest("POST", "/api/expected-billings", {
        ...args,
        entityId: billingEnt === defaultEntityId ? 0 : billingEnt,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/expected-billings"] });
      setBillingMonthInput("");
      setBillingAmountInput("");
      toast({ title: "Expected billing saved" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to save billing", description: error.message, variant: "destructive" });
    },
  });

  const deleteBillingMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("DELETE", `/api/expected-billings/${id}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/expected-billings"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to delete billing", description: error.message, variant: "destructive" });
    },
  });

  const saveRatesMutation = useMutation({
    mutationFn: async (rates: { monthOffset: number; percent: number }[]) => {
      const res = await apiRequest("PUT", "/api/collection-rates", { rates });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/collection-rates"] });
      setRateDraft({});
      setRatesDirty(false);
      toast({ title: "Collection percentages saved" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to save percentages", description: error.message, variant: "destructive" });
    },
  });

  const clearForecastMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("DELETE", "/api/monthly-forecasts", { entityId: entityScopeForWrite });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      toast({ title: "Excel forecast cleared", description: "All weeks are back to invoice-based projection." });
    },
    onError: (error: any) => {
      toast({ title: "Failed to clear forecast", description: error.message, variant: "destructive" });
    },
  });

  const deleteForecastLabelMutation = useMutation({
    mutationFn: async (args: { label: string; from?: string; to?: string }) => {
      const res = await apiRequest("DELETE", "/api/monthly-forecasts/by-label", { ...args, entityId: entityScopeForWrite });
      return res.json();
    },
    onSuccess: (data: { deleted: number }, args) => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      setDeleteForecastTarget(null);
      toast({
        title: "Forecast line deleted",
        description: `Removed ${data.deleted} "${args.label}" forecast ${data.deleted === 1 ? "entry" : "entries"}${args.from ? " from this period" : " from all periods"}.`,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to delete forecast line", description: error.message, variant: "destructive" });
    },
  });

  // Group typed forecast rows by week start (YYYY-MM-DD, stored in `month`).
  const excelByWeek = useMemo(() => {
    const m = new Map<string, MonthlyForecast[]>();
    for (const f of monthlyForecastsData) {
      if (!isWeekKey(f.month)) continue; // ignore any stale legacy YYYY-MM rows
      if (!m.has(f.month)) m.set(f.month, []);
      m.get(f.month)!.push(f);
    }
    return m;
  }, [monthlyForecastsData]);

  // Parse the pasted Excel grid into a flat list of forecast rows (live preview).
  // Header columns are week dates; each is normalized to its Sunday week-start.
  const parsedForecast = useMemo(() => {
    const text = forecastPasteText.replace(/\r/g, "");
    const lines = text.split("\n").filter((l) => l.trim() !== "");
    if (lines.length < 2) {
      return { rows: [] as { month: string; label: string; amount: number }[], weeks: [] as string[], unmatched: [] as string[], error: lines.length === 0 ? "" : "Paste a header row of weeks plus at least one category row." };
    }
    const splitRow = (l: string) => l.split("\t").length > 1 ? l.split("\t") : l.split(/ {2,}|,(?![^"]*"\b)/);
    const header = splitRow(lines[0]);
    const weekCols: { idx: number; week: string }[] = [];
    const unmatched: string[] = [];
    for (let i = 1; i < header.length; i++) {
      const week = parseWeekHeader(header[i]);
      if (week) weekCols.push({ idx: i, week });
      else if (header[i].trim()) unmatched.push(header[i].trim());
    }
    if (weekCols.length === 0) {
      return { rows: [], weeks: [], unmatched, error: "Couldn't read any week columns from the header row (e.g. \"9/7/2026\" or \"2026-09-07\")." };
    }
    const agg = new Map<string, { month: string; label: string; amount: number }>();
    for (let r = 1; r < lines.length; r++) {
      const cells = splitRow(lines[r]);
      const label = (cells[0] || "").trim();
      if (!label) continue;
      for (const wc of weekCols) {
        const raw = parseAmountCell(cells[wc.idx] || "");
        if (raw === null) continue;
        // Apply the import mode: "outflows" forces every amount negative
        // (money out), "inflows" forces positive, "sign" keeps it as typed.
        const val = forecastImportMode === "outflows" ? -Math.abs(raw)
          : forecastImportMode === "inflows" ? Math.abs(raw)
          : raw;
        // Multiple header columns can map to the same Sunday week — aggregate.
        const key = `${wc.week}::${label.toLowerCase()}`;
        const existing = agg.get(key);
        if (existing) existing.amount += val;
        else agg.set(key, { month: wc.week, label, amount: val });
      }
    }
    const rows = Array.from(agg.values());
    const weeks = Array.from(new Set(weekCols.map((c) => c.week))).sort();
    return { rows, weeks, unmatched, error: rows.length === 0 ? "No numbers found in the pasted rows." : "" };
  }, [forecastPasteText, forecastImportMode]);

  const updateBalanceMutation = useMutation({
    mutationFn: async (args: string | { amount: string; entityId: number }) => {
      const body = typeof args === "string" ? { amount: args, entityId: 0 } : args;
      const res = await apiRequest("PUT", "/api/bank-balance", body);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/bank-balance"] });
      queryClient.invalidateQueries({ queryKey: ["/api/bank-balances"] });
      setEditingBalance(false);
      setEditingEntityBalanceId(null);
      toast({ title: "Bank balance updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update balance", description: error.message, variant: "destructive" });
    },
  });

  const createEntityMutation = useMutation({
    mutationFn: async (name: string) => {
      const res = await apiRequest("POST", "/api/entities", { name });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/entities"] });
      setNewEntityName("");
      toast({ title: "Entity added" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add entity", description: error.message, variant: "destructive" });
    },
  });

  const updateEntityMutation = useMutation({
    mutationFn: async ({ id, ...updates }: { id: number; name?: string; active?: boolean }) => {
      const res = await apiRequest("PATCH", `/api/entities/${id}`, updates);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/entities"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update entity", description: error.message, variant: "destructive" });
    },
  });

  const syncEntitiesMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/entities/sync-ramp");
      return res.json();
    },
    onSuccess: (data: { created: number; updated: number; total: number }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/entities"] });
      toast({ title: "Entities synced from Ramp", description: `${data.created} added, ${data.updated} updated — ${data.total} total.` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to sync entities", description: error.message, variant: "destructive" });
    },
  });

  const saveArCustomerEntityMutation = useMutation({
    mutationFn: async ({ customerName, entityId }: { customerName: string; entityId: number | null }) => {
      if (entityId == null) {
        const res = await apiRequest("DELETE", "/api/ar-customer-entities", { customerName });
        return res.json();
      }
      const res = await apiRequest("PUT", "/api/ar-customer-entities", { customerName, entityId });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ar-customer-entities"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to assign customer entity", description: error.message, variant: "destructive" });
    },
  });

  const updateMpWeekInflowMutation = useMutation({
    mutationFn: async (data: { weekStart: string; amount: string }) => {
      const res = await apiRequest("PUT", "/api/must-pay-week-inflows", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/must-pay-week-inflows"] });
      setEditingMpWeek(null);
      toast({ title: "Week inflow updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update", description: error.message, variant: "destructive" });
    },
  });

  const updateMpInflowMutation = useMutation({
    mutationFn: async (weeklyInflow: string) => {
      const res = await apiRequest("PUT", "/api/must-pay-settings", { weeklyInflow });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/must-pay-settings"] });
      setEditingMpInflow(false);
      toast({ title: "Weekly inflow assumption updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update", description: error.message, variant: "destructive" });
    },
  });

  const createCardMutation = useMutation({
    mutationFn: async (data: { name: string; creditLimit: string; currentBalance: string }) => {
      const res = await apiRequest("POST", "/api/credit-cards", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] });
      setNewCardName("");
      setNewCardLimit("");
      setNewCardBalance("");
      toast({ title: "Credit card added" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add card", description: error.message, variant: "destructive" });
    },
  });

  const updateCardMutation = useMutation({
    mutationFn: async ({ id, ...data }: { id: number; name?: string; creditLimit?: string; currentBalance?: string; entityId?: number | null }) => {
      const res = await apiRequest("PATCH", `/api/credit-cards/${id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] });
      setEditingCardId(null);
      toast({ title: "Credit card updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update card", description: error.message, variant: "destructive" });
    },
  });

  const deleteCardMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/credit-cards/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      toast({ title: "Credit card removed" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to remove card", description: error.message, variant: "destructive" });
    },
  });

  const createCardPaymentMutation = useMutation({
    mutationFn: async (data: { creditCardId: number; payDate: string; amount: string; note?: string; mustPay?: boolean }) => {
      const res = await apiRequest("POST", "/api/credit-card-payments", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] });
      setNewPaymentDate("");
      setNewPaymentAmount("");
      setNewPaymentNote("");
      setNewPaymentMustPay(false);
      toast({ title: "Scheduled payment added" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add payment", description: error.message, variant: "destructive" });
    },
  });

  const markCardPaymentPaidMutation = useMutation({
    mutationFn: async ({ id, paid }: { id: number; paid: boolean }) => {
      await apiRequest("PATCH", `/api/credit-card-payments/${id}/paid`, { paid });
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] });
      toast({ title: vars.paid ? "Payment marked as paid" : "Payment marked as unpaid" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update payment", description: error.message, variant: "destructive" });
    },
  });

  const deleteCardPaymentMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/credit-card-payments/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] });
      toast({ title: "Scheduled payment removed" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to remove payment", description: error.message, variant: "destructive" });
    },
  });

  const assignApCardMutation = useMutation({
    mutationFn: async ({ id, creditCardId }: { id: number; creditCardId: number | null }) => {
      const res = await apiRequest("PATCH", `/api/ap-aging/${id}/credit-card`, { creditCardId });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update card", description: error.message, variant: "destructive" });
    },
  });

  const syncRampApMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/ap-aging/sync-ramp");
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ap-vendor-priorities"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ap-installments"] });
      const skippedNote = data?.skippedCount ? `, ${data.skippedCount} skipped` : "";
      const flagsNote = data?.flagsRemoved ? ` ${data.flagsRemoved} paid vendor flag${data.flagsRemoved === 1 ? "" : "s"} cleared.` : "";
      const plansNote = data?.plansReattached ? ` ${data.plansReattached} payment plan${data.plansReattached === 1 ? "" : "s"} re-attached.` : "";
      const reasons = data?.skipReasons && Object.keys(data.skipReasons).length
        ? ` (${Object.entries(data.skipReasons).map(([k, v]) => `${k}: ${v}`).join("; ")})`
        : "";
      toast({
        title: `Synced ${data?.importedCount ?? 0} of ${data?.rawCount ?? 0} bills from Ramp${skippedNote}`,
        description: `${reasons}${flagsNote}${plansNote}`.trim() || undefined,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to sync from Ramp", description: error.message, variant: "destructive" });
    },
  });

  const importApMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/ap-aging/import", { method: "POST", body: formData });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      toast({ title: `AP Aging imported: ${data.importedCount} entries${data.skippedCount ? `, ${data.skippedCount} skipped` : ""}` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to import AP Aging", description: error.message, variant: "destructive" });
    },
  });

  const importArMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/ar-aging/import", { method: "POST", body: formData });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    onSuccess: (data) => {
      // NOTE: we intentionally do NOT recalculate customer history here. The
      // "Average Days to Pay" used for projections is imported separately via the
      // "Import Avg Days to Pay" button in this same AR Aging section and must not
      // be overwritten by re-importing the detail.
      queryClient.invalidateQueries({ queryKey: ["/api/ar-aging"] });
      toast({ title: `AR Aging imported: ${data.importedCount} entries${data.skippedCount ? `, ${data.skippedCount} skipped` : ""}` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to import AR Aging", description: error.message, variant: "destructive" });
    },
  });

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
      toast({ title: `Avg Days to Pay imported: ${data.importedCount} customers${data.skippedCount ? `, ${data.skippedCount} skipped` : ""}` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to import Avg Days to Pay", description: error.message, variant: "destructive" });
    },
  });

  const clearApMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/ap-aging");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      toast({ title: "AP Aging data cleared" });
    },
  });

  const clearArMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/ar-aging");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ar-aging"] });
      toast({ title: "AR Aging data cleared" });
    },
  });

  const overrideDateMutation = useMutation({
    mutationFn: async ({ id, overridePayDate }: { id: number; overridePayDate: string | null }) => {
      const res = await apiRequest("PATCH", `/api/ap-aging/${id}/override-date`, { overridePayDate });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setEditingApId(null);
      setOverrideDateInput("");
      toast({ title: "Payment date updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update payment date", description: error.message, variant: "destructive" });
    },
  });

  const savePlanMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber, installments }: { vendorName: string; invoiceNumber: string; installments: Array<{ payDate: string; amount: number }> }) => {
      const res = await apiRequest("PUT", "/api/ap-installments", { vendorName, invoiceNumber, installments });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-installments"] });
      setPlanAp(null);
      toast({ title: "Payment plan saved" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to save payment plan", description: error.message, variant: "destructive" });
    },
  });

  const clearPlanMutation = useMutation({
    mutationFn: async ({ vendorName, invoiceNumber }: { vendorName: string; invoiceNumber: string }) => {
      const params = new URLSearchParams({ vendorName, invoiceNumber });
      await apiRequest("DELETE", `/api/ap-installments?${params.toString()}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-installments"] });
      setPlanAp(null);
      toast({ title: "Payment plan removed" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to remove payment plan", description: error.message, variant: "destructive" });
    },
  });

  const openPlanDialog = (ap: ApAging) => {
    const key = `${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
    const existing = installmentsByInvoice.get(key);
    if (existing && existing.length > 0) {
      setPlanRows(
        existing.map(inst => ({
          payDate: format(new Date(inst.payDate), "yyyy-MM-dd"),
          amount: Number(inst.amount).toString(),
        }))
      );
    } else {
      // Seed with a single row defaulting to the bill's scheduled date + amount.
      setPlanRows([
        {
          payDate: format(new Date(ap.overridePayDate || ap.dueDate), "yyyy-MM-dd"),
          amount: Number(ap.amount).toString(),
        },
      ]);
    }
    setSplitCount("4");
    setSplitFrequency("weekly");
    setSplitStartDate(format(new Date(ap.overridePayDate || ap.dueDate), "yyyy-MM-dd"));
    setPlanAp(ap);
  };

  const applyEvenSplit = () => {
    if (!planAp) return;
    const n = parseInt(splitCount);
    if (!Number.isFinite(n) || n < 1) {
      toast({ title: "Enter a valid number of payments", variant: "destructive" });
      return;
    }
    const start = splitStartDate ? new Date(splitStartDate) : new Date();
    const total = Number(planAp.amount);
    // Split evenly, rounding each to cents and pushing the remainder into the
    // last installment so the plan always sums to the exact bill total.
    const per = Math.floor((total / n) * 100) / 100;
    const rows: Array<{ payDate: string; amount: string }> = [];
    let allocated = 0;
    for (let i = 0; i < n; i++) {
      const d = new Date(start);
      if (splitFrequency === "weekly") d.setDate(d.getDate() + i * 7);
      else if (splitFrequency === "biweekly") d.setDate(d.getDate() + i * 14);
      else if (splitFrequency === "monthly") d.setMonth(d.getMonth() + i);
      const amount = i === n - 1 ? Math.round((total - allocated) * 100) / 100 : per;
      allocated += per;
      rows.push({ payDate: format(d, "yyyy-MM-dd"), amount: amount.toString() });
    }
    setPlanRows(rows);
  };

  const planTotal = planRows.reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0);
  const planBillTotal = planAp ? Number(planAp.amount) : 0;
  const planRemaining = Math.round((planBillTotal - planTotal) * 100) / 100;

  const savePlan = () => {
    if (!planAp) return;
    const installments = planRows
      .filter(r => r.payDate && parseFloat(r.amount))
      .map(r => ({ payDate: r.payDate, amount: parseFloat(r.amount) }));
    if (installments.length === 0) {
      toast({ title: "Add at least one installment with a date and amount", variant: "destructive" });
      return;
    }
    if (installments.some(i => i.amount <= 0)) {
      toast({ title: "Installment amounts must be greater than 0", variant: "destructive" });
      return;
    }
    if (planRemaining < -0.005) {
      toast({ title: "Installments total more than the bill amount", variant: "destructive" });
      return;
    }
    savePlanMutation.mutate({
      vendorName: planAp.vendorName,
      invoiceNumber: planAp.invoiceNumber,
      installments,
    });
  };

  const categoryMutation = useMutation({
    mutationFn: async ({ id, category }: { id: number; category: string | null }) => {
      const res = await apiRequest("PATCH", `/api/ap-aging/${id}/category`, { category });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setEditingCategoryApId(null);
      setCategoryInput("");
      toast({ title: "Category updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update category", description: error.message, variant: "destructive" });
    },
  });

  const resetOutflowForm = () => {
    setShowAddOutflow(false);
    setEditingOutflowId(null);
    setOutflowName("");
    setOutflowAmount("");
    setOutflowDirection("outflow");
    setOutflowCategory("");
    setOutflowFrequency("once");
    setOutflowMustPay(false);
    setOutflowStartDate("");
    setOutflowEndDate("");
    setOutflowEntityId("");
    setOutflowTransferTo("");
  };

  const openAddOutflow = () => {
    resetOutflowForm();
    setShowAddOutflow(true);
  };

  const openEditOutflow = (item: ManualOutflow) => {
    setEditingOutflowId(item.id);
    setOutflowName(item.name);
    setOutflowAmount(Number(item.amount).toString());
    setOutflowDirection(item.direction === "inflow" ? "inflow" : "outflow");
    setOutflowCategory(item.category || "");
    setOutflowFrequency(item.frequency);
    setOutflowMustPay(!!item.mustPay);
    setOutflowStartDate(format(new Date(item.startDate), "yyyy-MM-dd"));
    setOutflowEndDate(item.endDate ? format(new Date(item.endDate), "yyyy-MM-dd") : "");
    setOutflowEntityId(item.entityId ? String(item.entityId) : "");
    setOutflowTransferTo(item.transferToEntityId ? String(item.transferToEntityId) : "");
    setShowAddOutflow(true);
  };

  const addOutflowMutation = useMutation({
    mutationFn: async (data: { name: string; amount: string; direction: string; category: string | null; frequency: string; mustPay: boolean; startDate: string; endDate?: string; entityId?: number | null; transferToEntityId?: number | null }) => {
      const res = await apiRequest("POST", "/api/manual-outflows", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manual-outflows"] });
      resetOutflowForm();
      toast({ title: "Forecast item added" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add item", description: error.message, variant: "destructive" });
    },
  });

  const updateOutflowMutation = useMutation({
    mutationFn: async ({ id, ...data }: { id: number; name: string; amount: string; direction: string; category: string | null; frequency: string; mustPay: boolean; startDate: string; endDate?: string | null; entityId?: number | null; transferToEntityId?: number | null }) => {
      const res = await apiRequest("PATCH", `/api/manual-outflows/${id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manual-outflows"] });
      resetOutflowForm();
      toast({ title: "Forecast item updated" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update item", description: error.message, variant: "destructive" });
    },
  });

  const submitOutflow = () => {
    const ownerEntity = outflowEntityId ? parseInt(outflowEntityId) : null;
    const transferTo = outflowTransferTo ? parseInt(outflowTransferTo) : null;
    const payload = {
      name: outflowName,
      amount: outflowAmount,
      direction: transferTo != null ? "outflow" : outflowDirection,
      category: outflowCategory.trim() || null,
      frequency: outflowFrequency,
      mustPay: outflowDirection === "outflow" ? outflowMustPay : false,
      startDate: outflowStartDate,
      endDate: outflowEndDate || null,
      entityId: ownerEntity,
      // A transfer must go to a DIFFERENT entity than the owner.
      transferToEntityId:
        transferTo != null && transferTo !== resolveEntityId(ownerEntity) ? transferTo : null,
    };
    if (editingOutflowId != null) {
      updateOutflowMutation.mutate({ id: editingOutflowId, ...payload });
    } else {
      addOutflowMutation.mutate({ ...payload, endDate: outflowEndDate || undefined });
    }
  };

  const deleteOutflowMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("DELETE", `/api/manual-outflows/${id}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/manual-outflows"] });
      toast({ title: "Forecast item removed" });
    },
  });

  const saveGridMutation = useMutation({
    mutationFn: async (args: { months: string[]; labels: string[]; forecasts: { month: string; label: string; amount: number }[] }) => {
      const res = await apiRequest("POST", "/api/monthly-forecasts/grid", { ...args, entityId: entityScopeForWrite });
      return res.json();
    },
    onSuccess: (data: MonthlyForecast[]) => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      setShowGrid(false);
      setViewMode("weekly");
      toast({ title: "Forecast saved", description: `Forecast now has ${data.length} values. Switched to weekly view.` });
    },
    onError: (error: any) => {
      toast({ title: "Failed to save forecast", description: error.message, variant: "destructive" });
    },
  });

  const apCategories = useMemo(() => {
    const cats = new Set<string>();
    apAgingData.forEach(ap => {
      if (ap.category) cats.add(ap.category);
    });
    return Array.from(cats).sort();
  }, [apAgingData]);

  // Master list of category names for every category dropdown: union of the
  // canonical categories table, AP categories, manual item categories, and
  // forecast labels — so a category typed in one place shows up everywhere.
  const categoryOptions = useMemo(() => {
    const s = new Set<string>();
    categoriesData.forEach(c => { if (c.name?.trim()) s.add(c.name.trim()); });
    apAgingData.forEach(ap => { if (ap.category?.trim()) s.add(ap.category.trim()); });
    manualOutflowsData.forEach(m => { if (m.category?.trim()) s.add(m.category.trim()); });
    monthlyForecastsData.forEach(f => { if (f.label?.trim()) s.add(f.label.trim()); });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [categoriesData, apAgingData, manualOutflowsData, monthlyForecastsData]);

  // The weeks shown in the typed forecast grid: this week forward (Sunday
  // starts), plus any week that already has a saved forecast value.
  const gridWeeks = useMemo(() => {
    const weeks = new Set<string>();
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    base.setDate(base.getDate() - base.getDay());
    for (let i = 0; i < 13; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i * 7);
      weeks.add(weekStartKey(d));
    }
    monthlyForecastsData.forEach(f => { if (isWeekKey(f.month)) weeks.add(f.month); });
    return Array.from(weeks).sort();
  }, [monthlyForecastsData]);

  // Rows of the typed grid: every known category plus any saved forecast label.
  const gridRows = useMemo(() => {
    const s = new Set<string>(categoryOptions);
    monthlyForecastsData.forEach(f => { if (f.label?.trim()) s.add(f.label.trim()); });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [categoryOptions, monthlyForecastsData]);

  // Open the typed grid, seeding directions + cell values from saved forecasts.
  const openGrid = () => {
    const dirs: Record<string, "inflow" | "outflow"> = {};
    const vals: Record<string, string> = {};
    for (const f of monthlyForecastsData) {
      const amt = Number(f.amount);
      vals[`${f.label}__${f.month}`] = Math.abs(amt).toString();
      // Infer the row's direction from saved sign; any negative makes it outflow.
      if (!(f.label in dirs) || amt < 0) dirs[f.label] = amt < 0 ? "outflow" : "inflow";
    }
    for (const row of gridRows) {
      if (!(row in dirs)) dirs[row] = "outflow";
    }
    setGridDirections(dirs);
    setGridValues(vals);
    setShowGrid(true);
  };

  const saveGrid = () => {
    const forecasts: { month: string; label: string; amount: number }[] = [];
    for (const row of gridRows) {
      const sign = gridDirections[row] === "inflow" ? 1 : -1;
      for (const week of gridWeeks) {
        const raw = gridValues[`${row}__${week}`];
        if (raw == null || raw.trim() === "") continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n === 0) continue;
        forecasts.push({ month: week, label: row, amount: sign * Math.abs(n) });
      }
    }
    saveGridMutation.mutate({ months: gridWeeks, labels: gridRows, forecasts });
  };

  const filteredApData = useMemo(() => {
    return apAgingData.filter(ap => {
      if (apFilterVendor && !ap.vendorName.toLowerCase().includes(apFilterVendor.toLowerCase())) return false;
      if (apFilterCategory && apFilterCategory !== "__all__") {
        if (apFilterCategory === "__none__") {
          if (ap.category) return false;
        } else {
          if (ap.category !== apFilterCategory) return false;
        }
      }
      return true;
    });
  }, [apAgingData, apFilterVendor, apFilterCategory]);

  const sortedApData = useMemo(() => {
    if (!apSortField) return filteredApData;
    return [...filteredApData].sort((a, b) => {
      let aVal: string | number | null;
      let bVal: string | number | null;
      if (apSortField === "amount") {
        aVal = Number(a.amount);
        bVal = Number(b.amount);
      } else if (apSortField === "invoiceDate" || apSortField === "dueDate") {
        aVal = new Date(a[apSortField]).getTime();
        bVal = new Date(b[apSortField]).getTime();
      } else if (apSortField === "overridePayDate") {
        aVal = a.overridePayDate ? new Date(a.overridePayDate).getTime() : null;
        bVal = b.overridePayDate ? new Date(b.overridePayDate).getTime() : null;
        if (aVal === null && bVal === null) return 0;
        if (aVal === null) return 1;
        if (bVal === null) return -1;
      } else {
        aVal = (a[apSortField] || "").toLowerCase();
        bVal = (b[apSortField] || "").toLowerCase();
      }
      if (aVal < bVal) return apSortDirection === "asc" ? -1 : 1;
      if (aVal > bVal) return apSortDirection === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredApData, apSortField, apSortDirection]);

  const handleApSort = (field: typeof apSortField) => {
    if (apSortField === field) {
      if (apSortDirection === "asc") setApSortDirection("desc");
      else { setApSortField(null); setApSortDirection("asc"); }
    } else {
      setApSortField(field);
      setApSortDirection("asc");
    }
  };

  const SortIcon = ({ field }: { field: typeof apSortField }) => {
    if (apSortField !== field) return <ArrowUpDown className="w-3 h-3 ml-1 opacity-40" />;
    return apSortDirection === "asc" ? <ArrowUp className="w-3 h-3 ml-1" /> : <ArrowDown className="w-3 h-3 ml-1" />;
  };

  const bulkOverrideMutation = useMutation({
    mutationFn: async ({ ids, overridePayDate }: { ids: number[]; overridePayDate: string | null }) => {
      await apiRequest("PATCH", "/api/ap-aging/bulk-override-date", { ids, overridePayDate });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setSelectedApIds(new Set());
      setShowBulkDatePicker(false);
      setBulkDateInput("");
      toast({ title: "Scheduled pay dates updated" });
    },
  });

  const bulkPushMutation = useMutation({
    mutationFn: async ({ ids, days }: { ids: number[]; days: number }) => {
      await apiRequest("PATCH", "/api/ap-aging/bulk-push-date", { ids, days });
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setSelectedApIds(new Set());
      const weeks = Math.round(vars.days / 7);
      toast({ title: `Pay date set to ${weeks} week${weeks === 1 ? "" : "s"} from today` });
    },
  });

  const bulkCategoryMutation = useMutation({
    mutationFn: async ({ ids, category }: { ids: number[]; category: string | null }) => {
      const res = await apiRequest("PATCH", "/api/ap-aging/bulk-category", { ids, category });
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setSelectedApIds(new Set());
      setShowBulkCategoryPicker(false);
      setBulkCategoryInput("");
      const propagated = data?.propagatedCount ?? 0;
      toast({
        title: "Categories updated",
        description: `Updated ${data?.count ?? 0} selected, ${propagated} total bills after vendor propagation.`,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update categories", description: error.message, variant: "destructive" });
    },
  });

  const moveToMuseumMutation = useMutation({
    mutationFn: async ({ ids, skipVendorPropagation }: { ids: number[]; skipVendorPropagation?: boolean }) => {
      const res = await apiRequest("PATCH", "/api/ap-aging/bulk-category", {
        ids,
        category: MOTION_MUSEUM_CATEGORY,
        skipVendorPropagation: skipVendorPropagation ?? false,
      });
      return res.json();
    },
    onSuccess: (data: any, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setSelectedApIds(new Set());
      setMuseumMoveConfirm(null);
      const propagated = data?.propagatedCount ?? 0;
      toast({
        title: "Moved to Motion Museum",
        description: vars.skipVendorPropagation
          ? `${data?.count ?? 0} bill${(data?.count ?? 0) === 1 ? "" : "s"} moved (other bills from the same vendor were left alone). Find them on the Motion Museum page.`
          : `${data?.count ?? 0} bill${(data?.count ?? 0) === 1 ? "" : "s"} moved (${propagated} total after vendor propagation). Find them on the Motion Museum page.`,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to move to Motion Museum", description: error.message, variant: "destructive" });
    },
  });

  // Before moving bills to Motion Museum, check whether vendor propagation
  // would drag along other open bills from the same vendor(s). If so, ask the
  // user to confirm; otherwise move immediately.
  const requestMoveToMuseum = (ids: number[]) => {
    const selectedBills = apAgingData.filter((ap) => ids.includes(ap.id));
    const selectedVendorKeys = new Set(selectedBills.map((ap) => normalizeVendorKey(ap.vendorName)));
    const idSet = new Set(ids);
    const draggedAlong = apAgingData.filter(
      (ap) =>
        !idSet.has(ap.id) &&
        selectedVendorKeys.has(normalizeVendorKey(ap.vendorName)) &&
        !isMotionMuseumCategory(ap.category),
    );
    if (draggedAlong.length === 0) {
      moveToMuseumMutation.mutate({ ids });
      return;
    }
    const vendors = Array.from(new Set(draggedAlong.map((ap) => ap.vendorName.trim())));
    setMuseumMoveConfirm({ ids, extraCount: draggedAlong.length, vendors });
  };

  const bulkAssignCardMutation = useMutation({
    mutationFn: async ({ ids, creditCardId }: { ids: number[]; creditCardId: number | null }) => {
      const res = await apiRequest("PATCH", "/api/ap-aging/bulk-credit-card", { ids, creditCardId });
      return res.json();
    },
    onSuccess: (data: any, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      setSelectedApIds(new Set());
      setShowBulkCardPicker(false);
      setBulkCardInput("");
      const card = creditCardsData.find((c) => c.id === variables.creditCardId);
      toast({
        title: variables.creditCardId === null ? "Switched to cash" : "Marked to pay by credit card",
        description: variables.creditCardId === null
          ? `${data?.count ?? 0} bills will be paid with cash.`
          : `${data?.count ?? 0} bills will be charged to ${card?.name ?? "the selected card"}.`,
      });
    },
    onError: (error: any) => {
      toast({ title: "Failed to update card", description: error.message, variant: "destructive" });
    },
  });

  // Uploaded per-customer "Average Days to Pay" (counted from the INVOICE DATE),
  // imported via the AR Aging section's "Import Avg Days to Pay" button below.
  // This drives AR collection projections.
  // Match the uploaded avg-days-to-pay to the aging detail primarily by company
  // id (the "ID" column on the avg-days report vs "Company ID" on the aging
  // report), which is more reliable than customer names that can differ slightly
  // between the two reports. Names are kept as a fallback so older data (or rows
  // without an id) still match.
  const customerHistoryByCompanyId = useMemo(() => {
    const map = new Map<string, number>();
    customerHistory.forEach(ch => {
      const cid = ch.companyId?.trim().toLowerCase();
      if (cid) map.set(cid, ch.avgDaysToPay);
    });
    return map;
  }, [customerHistory]);

  const customerHistoryMap = useMemo(() => {
    const map = new Map<string, number>();
    customerHistory.forEach(ch => {
      map.set(normalizeVendorKey(ch.customerName), ch.avgDaysToPay);
    });
    return map;
  }, [customerHistory]);

  // Dollar-weighted profile of WHERE in a month customers' payments land,
  // built from each customer's avg days-to-pay (assuming monthly billing
  // cycles, the day-of-month a payment arrives is avgDays mod 30). Each
  // customer is weighted by their open AR so big customers move the curve
  // more. Used to spread each month's Expected AR Collections across that
  // month's weeks instead of lumping them into the week of the 1st.
  const payDayWeights = useMemo(() => {
    if (customerHistory.length === 0) return [] as Array<{ day: number; weight: number }>;
    const arByCompanyId = new Map<string, number>();
    const arByName = new Map<string, number>();
    for (const ar of arAgingData) {
      const amt = Number(ar.amount) || 0;
      if (amt <= 0) continue;
      const cid = ar.companyId?.trim().toLowerCase();
      if (cid) arByCompanyId.set(cid, (arByCompanyId.get(cid) || 0) + amt);
      const nk = normalizeVendorKey(ar.customerName);
      arByName.set(nk, (arByName.get(nk) || 0) + amt);
    }
    return customerHistory.map((ch) => {
      const raw = ((ch.avgDaysToPay % 30) + 30) % 30;
      const day = raw === 0 ? 30 : raw;
      const cid = ch.companyId?.trim().toLowerCase();
      const weight =
        (cid ? arByCompanyId.get(cid) : undefined) ??
        arByName.get(normalizeVendorKey(ch.customerName)) ??
        1; // customers without current open AR still count, just lightly
      return { day, weight };
    });
  }, [customerHistory, arAgingData]);

  const arWithProjectedDates = useMemo(() => {
    return arAgingData.map(ar => {
      // Project collection off the invoice date using the customer's average
      // number of days to pay. Match by company id first, then by name. Any
      // customer without an uploaded number defaults to net 30 (invoice date + 30).
      const cid = ar.companyId?.trim().toLowerCase();
      const avgDaysToPay =
        (cid ? customerHistoryByCompanyId.get(cid) : undefined) ??
        customerHistoryMap.get(normalizeVendorKey(ar.customerName)) ??
        30;
      const projectedCollectionDate = addDays(parseLocalDate(ar.invoiceDate), avgDaysToPay);
      return { ...ar, projectedCollectionDate, avgDaysToPay };
    });
  }, [arAgingData, customerHistoryByCompanyId, customerHistoryMap]);

  const forecastEvents = useMemo(() => {
    if (apAgingData.length === 0 && arWithProjectedDates.length === 0 && manualOutflowsData.length === 0 && creditCardPaymentsData.length === 0) return [];

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const events: Array<{ date: Date; arIn: number; apOut: number; manualOut: number; manualIn: number; apCategory?: string; manualCategory?: string; manualInCategory?: string; apId?: number; arId?: number; apVendor?: string; mustPay?: boolean }> = [];

    arWithProjectedDates.forEach(ar => {
      // In-collections invoices, written-off invoices, credit balances
      // (negative Total Due from the "Cash & Credits" column), and invoices from
      // customers flagged uncollectable are not expected to be collected, so they
      // are excluded from projected inflows.
      if (ar.inCollections || ar.writtenOff || Number(ar.amount) <= 0) return;
      if (isExcludedArPub(ar.pubs)) return;
      if (uncollectableSet.has(normalizeVendorKey(ar.customerName))) return;
      const collDate = new Date(ar.projectedCollectionDate.getTime());
      if (collDate < today) collDate.setTime(today.getTime());
      events.push({ date: collDate, arIn: Number(ar.amount), apOut: 0, manualOut: 0, manualIn: 0, arId: ar.id });
    });

    apAgingData.forEach(ap => {
      // Motion Museum bills live on their own dedicated page with their own
      // forecast breakdown, so they are excluded from the main forecast.
      if (isMotionMuseumCategory(ap.category)) return;
      // Bills charged to a credit card are paid by the card, not cash, so they
      // are removed from the cash forecast outflows entirely.
      if (ap.creditCardId) return;
      const paidKey = `${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
      // Bills manually marked as paid are settled, so they are removed from the
      // cash forecast outflows entirely.
      if (paidSet.has(paidKey)) return;
      // Partial payments reduce what's still owed; only the remaining balance
      // flows into the forecast. Fully covered bills drop out entirely.
      const billRemaining = Math.max(0, Math.round((Number(ap.amount) - (partialMap.get(paidKey) || 0)) * 100) / 100);
      if (billRemaining <= 0.005) return;
      const planKey = `${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
      // Bills flagged as "must pay" feed the must-pay-only ending balance.
      // Installments and the remainder inherit the bill's flag.
      const isMustPay = mustPaySet.has(paidKey) || mustPayCategorySet.has(normalizeVendorKey(ap.category || "Uncategorized"));
      const plan = installmentsByInvoice.get(planKey);
      if (plan && plan.length > 0) {
        // Bill has a payment plan: emit one outflow per installment, keeping
        // the bill's category and id (for drilldown). The total emitted across
        // installments is capped at the remaining balance, so partial payments
        // consume the earliest installments first.
        let planned = 0;
        let budget = billRemaining;
        [...plan]
          .sort((a, b) => new Date(a.payDate).getTime() - new Date(b.payDate).getTime())
          .forEach(inst => {
            if (budget <= 0.005) return;
            const payDate = parseLocalDate(inst.payDate);
            if (payDate < today) payDate.setTime(today.getTime());
            const amt = Math.min(Number(inst.amount), budget);
            budget = Math.round((budget - amt) * 100) / 100;
            planned += amt;
            events.push({ date: payDate, arIn: 0, apOut: amt, manualOut: 0, manualIn: 0, apCategory: ap.category || "Uncategorized", apId: ap.id, apVendor: ap.vendorName, mustPay: isMustPay });
          });
        // Any unscheduled remainder still falls due at the bill's normal pay
        // date so the full balance is never dropped from the forecast.
        // (Remaining balance already nets out partial payments.)
        const remainder = Math.round((billRemaining - planned) * 100) / 100;
        if (remainder > 0.005) {
          const payDate = ap.overridePayDate ? parseLocalDate(ap.overridePayDate) : parseLocalDate(ap.dueDate);
          if (payDate < today) payDate.setTime(today.getTime());
          events.push({ date: payDate, arIn: 0, apOut: remainder, manualOut: 0, manualIn: 0, apCategory: ap.category || "Uncategorized", apId: ap.id, apVendor: ap.vendorName, mustPay: isMustPay });
        }
        return;
      }
      const payDate = ap.overridePayDate ? parseLocalDate(ap.overridePayDate) : parseLocalDate(ap.dueDate);
      if (payDate < today) payDate.setTime(today.getTime());
      events.push({ date: payDate, arIn: 0, apOut: billRemaining, manualOut: 0, manualIn: 0, apCategory: ap.category || "Uncategorized", apId: ap.id, apVendor: ap.vendorName, mustPay: isMustPay });
    });

    manualOutflowsData.forEach(outflow => {
      const amount = Number(outflow.amount);
      const start = parseLocalDate(outflow.startDate);
      const isTransfer = outflow.transferToEntityId != null;
      // Group label: prefer the user-set category, else fall back to the item name.
      const label = (outflow.category && outflow.category.trim()) || outflow.name;
      // Which legs of this item apply to the current entity view?
      // Normal items have one leg (their direction). Intercompany transfers
      // have an outflow leg (owner) and an inflow leg (receiver): "All entities"
      // shows both (netting to zero); a single-entity view shows only its leg.
      const legs: Array<"in" | "out"> = [];
      if (!isTransfer) {
        legs.push(outflow.direction === "inflow" ? "in" : "out");
      } else {
        if (entityMatches(outflow.entityId)) legs.push("out");
        if (entityMatches(outflow.transferToEntityId)) legs.push("in");
      }
      if (legs.length === 0) return;
      const mkEvent = (date: Date, dir: "in" | "out") => dir === "in"
        ? { date, arIn: 0, apOut: 0, manualOut: 0, manualIn: amount, manualInCategory: label }
        : { date, arIn: 0, apOut: 0, manualOut: amount, manualIn: 0, manualCategory: label, mustPay: outflow.mustPay || mustPayCategorySet.has(normalizeVendorKey(label)) };
      const pushLegs = (d: Date) => legs.forEach(dir => events.push(mkEvent(new Date(d), dir)));

      if (outflow.frequency === "once") {
        const d = new Date(start);
        if (d < today) d.setTime(today.getTime());
        pushLegs(d);
      } else if (["weekly", "biweekly", "bimonthly", "monthly"].includes(outflow.frequency)) {
        const end = outflow.endDate ? parseLocalDate(outflow.endDate) : new Date(today.getTime() + 365 * 24 * 60 * 60 * 1000);
        // Step from the ORIGINAL start date so the cadence (day of week /
        // day of month) is preserved; past occurrences are simply skipped
        // instead of re-anchoring the schedule to today (which would shift
        // e.g. a Sunday weekly item onto today's weekday and change how many
        // occurrences fall in a given month).
        let current = new Date(start);
        let safetyCounter = 0;
        while (current <= end && safetyCounter < 1000) {
          if (current >= today) pushLegs(current);
          if (outflow.frequency === "weekly") {
            current.setDate(current.getDate() + 7);
          } else if (outflow.frequency === "biweekly") {
            current.setDate(current.getDate() + 14);
          } else if (outflow.frequency === "bimonthly") {
            current.setMonth(current.getMonth() + 2);
          } else if (outflow.frequency === "monthly") {
            current.setMonth(current.getMonth() + 1);
          }
          safetyCounter++;
        }
      }
    });

    // Scheduled credit card paydowns are real cash leaving the bank to pay the
    // card company, so they count as outflows on their pay date. (The bills
    // charged to the card are already excluded above, so this is not a double
    // count.) The same paydown also restores the card's available credit in the
    // card summary/timeline.
    // All card paydowns roll up into a single "Credit Card Payments" category
    // in the forecast breakdown, regardless of which card they belong to.
    creditCardPaymentsData.forEach(p => {
      const amount = Number(p.amount);
      if (!(amount > 0)) return;
      // Payments marked as paid have already cleared the bank, so they no
      // longer count as forecast outflows. Unpaid payments never disappear on
      // their own — a past-dated unpaid payment folds into today instead.
      if (p.paid) return;
      const payDate = parseLocalDate(p.payDate);
      if (payDate < today) payDate.setTime(today.getTime());
      events.push({ date: payDate, arIn: 0, apOut: 0, manualOut: amount, manualIn: 0, manualCategory: "Credit Card Payments", mustPay: !!p.mustPay || mustPayCategorySet.has(normalizeVendorKey("Credit Card Payments")) });
    });

    return events;
  }, [apAgingData, arWithProjectedDates, manualOutflowsData, installmentsByInvoice, uncollectableSet, paidSet, partialMap, mustPaySet, mustPayCategorySet, creditCardPaymentsData, creditCardsData]);

  // Per-card credit usage: bills charged to each card consume its available
  // credit, but scheduled paydowns pay the card off and restore the limit.
  // Projected balance = max(0, currentBalance + charges - scheduled paydowns)
  // (clamped at 0, mirroring the limit timeline); available = limit - that.
  const creditCardSummary = useMemo(() => {
    const byCard = creditCardsData.map(card => {
      const charged = apAgingData.filter(ap => ap.creditCardId === card.id);
      const chargedTotal = charged.reduce((sum, ap) => sum + Number(ap.amount), 0);
      const scheduledPayments = (paymentsByCard.get(card.id) || [])
        .filter(p => !p.paid) // paid paydowns are already reflected in the card's current balance
        .reduce((sum, p) => sum + Number(p.amount), 0);
      const limit = Number(card.creditLimit) || 0;
      const balance = Number(card.currentBalance) || 0;
      const projectedBalance = Math.max(0, balance + chargedTotal - scheduledPayments);
      const available = limit - projectedBalance;
      return { card, chargedCount: charged.length, chargedTotal, scheduledPayments, limit, balance, projectedBalance, available };
    });
    const totalLimit = byCard.reduce((s, c) => s + c.limit, 0);
    const totalAvailable = byCard.reduce((s, c) => s + c.available, 0);
    const totalCharged = byCard.reduce((s, c) => s + c.chargedTotal, 0);
    return { byCard, totalLimit, totalAvailable, totalCharged };
  }, [creditCardsData, apAgingData, paymentsByCard]);

  // Month-by-month limit timeline for the card open in the schedule dialog.
  // Beginning balance starts at the card's current balance. Each month adds AP
  // bills charged to the card (by effective pay date) and subtracts scheduled
  // paydowns; ending balance is clamped at >= 0 and carried forward.
  const timelineCard = creditCardsData.find(c => c.id === timelineCardId) || null;
  const timelineData = useMemo(() => {
    if (!timelineCard) return [];
    const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const now = new Date();
    const currentKey = monthKey(startOfMonth(now));

    // Bucket charges (AP bills on this card) by effective pay-date month; past-due
    // bills fold into the current month so nothing is dropped before the horizon.
    const chargesByMonth = new Map<string, number>();
    apAgingData
      .filter(ap => ap.creditCardId === timelineCard.id)
      .forEach(ap => {
        const payDate = startOfMonth(new Date(ap.overridePayDate || ap.dueDate));
        let key = monthKey(payDate);
        if (key < currentKey) key = currentKey;
        chargesByMonth.set(key, (chargesByMonth.get(key) || 0) + Number(ap.amount));
      });

    // Bucket scheduled paydowns by pay-date month (past dates fold into current).
    const paymentsByMonth = new Map<string, number>();
    (paymentsByCard.get(timelineCard.id) || []).forEach(p => {
      if (p.paid) return; // already reflected in the card's current balance
      const payDate = startOfMonth(parseLocalDate(p.payDate));
      let key = monthKey(payDate);
      if (key < currentKey) key = currentKey;
      paymentsByMonth.set(key, (paymentsByMonth.get(key) || 0) + Number(p.amount));
    });

    // Horizon: current month through latest activity, min 6 months, cap 36.
    const allKeys = [...Array.from(chargesByMonth.keys()), ...Array.from(paymentsByMonth.keys())];
    let monthsNeeded = 6;
    allKeys.forEach(k => {
      const [y, m] = k.split("-").map(Number);
      const diff = (y - now.getFullYear()) * 12 + (m - 1 - now.getMonth()) + 1;
      if (diff > monthsNeeded) monthsNeeded = diff;
    });
    monthsNeeded = Math.min(monthsNeeded, 36);

    const limit = Number(timelineCard.creditLimit) || 0;
    let beginning = Number(timelineCard.currentBalance) || 0;
    const rows: { key: string; label: string; beginning: number; charges: number; payments: number; ending: number; available: number }[] = [];
    const base = startOfMonth(now);
    for (let i = 0; i < monthsNeeded; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() + i, 1);
      const key = monthKey(d);
      const charges = chargesByMonth.get(key) || 0;
      const payments = paymentsByMonth.get(key) || 0;
      const ending = Math.max(0, beginning + charges - payments);
      rows.push({
        key,
        label: format(d, "MMM yyyy"),
        beginning,
        charges,
        payments,
        ending,
        available: limit - ending,
      });
      beginning = ending;
    }
    return rows;
  }, [timelineCard, apAgingData, paymentsByCard]);

  // Expected AR collections from entered billings + collection curve:
  // each billing month's amount is spread across future months using the
  // saved percentages (offset 0 = the billing month itself). Collection
  // months already in the past fold into the current month so nothing is
  // dropped from the forecast.
  const billingCollectionsByMonth = useMemo(() => {
    const map = new Map<string, number>();
    if (expectedBillingsData.length === 0 || collectionRatesData.length === 0) return map;
    const now = new Date();
    const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    for (const b of expectedBillingsData) {
      const m = (b.month || "").match(/^(\d{4})-(\d{2})$/);
      if (!m) continue;
      const amount = Number(b.amount);
      if (!(amount > 0)) continue;
      for (const r of collectionRatesData) {
        const pct = Number(r.percent);
        if (!(pct > 0)) continue;
        const d = new Date(+m[1], +m[2] - 1 + r.monthOffset, 1);
        let key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        if (key < currentKey) key = currentKey;
        map.set(key, (map.get(key) || 0) + amount * pct / 100);
      }
    }
    return map;
  }, [expectedBillingsData, collectionRatesData]);

  // Builds the period-by-period forecast. `vendorKey` (normalized) optionally
  // scopes the result to a single vendor's AP outflows for the breakdown table's
  // vendor filter; passing "" produces the full, unfiltered forecast used by the
  // summary metrics and the projection chart.
  const computeForecast = (vendorKey: string, modeOverride?: "weekly" | "monthly") => {
    const currentBalance = Number(bankBalanceData?.amount) || 0;
    const isMonthly = (modeOverride ?? viewMode) === "monthly";
    // When a vendor filter is active, keep just that vendor's AP events and drop
    // AR / manual / Excel rows (which aren't vendor-specific).
    const scopedEvents = (vendorKey
      ? forecastEvents.filter(e => e.apVendor && normalizeVendorKey(e.apVendor) === vendorKey)
      : forecastEvents
    // Apply the 2027+ cutoff to each event's ACTUAL date, not just the period
    // start. Otherwise a week starting Dec 27, 2026 would sweep in Jan 1-2, 2027
    // events in the weekly view while the monthly view excludes them, making the
    // two views disagree on the projected end balance.
    ).filter(e => showBeyond2026 || e.date.getFullYear() <= 2026);
    // Typed/grid forecast is entered by week. It applies in both the weekly view
    // and the monthly view (where weeks are rolled up into their month) so the two
    // views always match. Suppressed only while filtering by vendor.
    const excelWeeks = (!vendorKey) ? new Set(excelByWeek.keys()) : new Set<string>();
    const billingMonths = (!vendorKey) ? billingCollectionsByMonth : new Map<string, number>();
    if (scopedEvents.length === 0 && excelWeeks.size === 0 && billingMonths.size === 0) return [];

    const emptyPeriod = (periodStart: Date) => ({
      periodStart: new Date(periodStart), arIn: 0, apOut: 0, manualOut: 0, manualIn: 0, mustPayOut: 0,
      apByCategory: {} as Record<string, number>, manualByCategory: {} as Record<string, number>,
      manualInByCategory: {} as Record<string, number>,
      apIdsByCategory: {} as Record<string, number[]>, arIds: [] as number[],
      apAmountsById: {} as Record<number, number>,
      excelInByCategory: {} as Record<string, number>, excelOutByCategory: {} as Record<string, number>,
      mustPayItems: [] as Array<{ name: string; category: string; amount: number; date: Date | null; kind: "ap" | "manual" | "forecast" }>,
    });

    const periodMap = new Map<string, ReturnType<typeof emptyPeriod>>();

    scopedEvents.forEach(event => {
      let periodKey: string;
      let periodStart: Date;

      if (isMonthly) {
        periodStart = startOfMonth(event.date);
        periodKey = format(periodStart, "yyyy-MM");
      } else {
        const d = new Date(event.date);
        const day = d.getDay();
        const diff = d.getDate() - day;
        periodStart = new Date(d.setDate(diff));
        periodStart.setHours(0, 0, 0, 0);
        periodKey = format(periodStart, "yyyy-MM-dd");
      }

      if (!periodMap.has(periodKey)) {
        periodMap.set(periodKey, emptyPeriod(periodStart));
      }
      const period = periodMap.get(periodKey)!;
      period.arIn += event.arIn;
      period.apOut += event.apOut;
      period.manualOut += event.manualOut;
      period.manualIn += event.manualIn;
      // Must-pay outflows (flagged AP bills + must-pay manual items) feed the
      // stricter "pay only what we must" ending balance.
      if (event.mustPay) {
        period.mustPayOut += event.apOut + event.manualOut;
        if (event.apOut > 0) {
          period.mustPayItems.push({ name: event.apVendor || "AP Bill", category: event.apCategory || "Uncategorized", amount: event.apOut, date: event.date, kind: "ap" });
        }
        if (event.manualOut > 0) {
          period.mustPayItems.push({ name: event.manualCategory || "Manual Item", category: event.manualCategory || "Uncategorized", amount: event.manualOut, date: event.date, kind: "manual" });
        }
      }
      if (event.apOut > 0 && event.apCategory) {
        period.apByCategory[event.apCategory] = (period.apByCategory[event.apCategory] || 0) + event.apOut;
        if (event.apId != null) {
          if (!period.apIdsByCategory[event.apCategory]) period.apIdsByCategory[event.apCategory] = [];
          period.apIdsByCategory[event.apCategory].push(event.apId);
          period.apAmountsById[event.apId] = (period.apAmountsById[event.apId] || 0) + event.apOut;
        }
      }
      if (event.arIn > 0 && event.arId != null) {
        period.arIds.push(event.arId);
      }
      if (event.manualOut > 0 && event.manualCategory) {
        period.manualByCategory[event.manualCategory] = (period.manualByCategory[event.manualCategory] || 0) + event.manualOut;
      }
      if (event.manualIn > 0 && event.manualInCategory) {
        period.manualInByCategory[event.manualInCategory] = (period.manualInByCategory[event.manualInCategory] || 0) + event.manualIn;
      }
    });

    // Merge typed/grid forecast rows ADDITIVELY into the period map. These add to
    // AR/AP/manual flows rather than replacing them, so a typed forecast and
    // imported invoices can coexist. In the weekly view each typed week lands in
    // its own Sunday week-start period; in the monthly view the weeks are rolled
    // up into their month so weekly and monthly always match. Suppressed while a
    // vendor filter is active.
    if (!vendorKey) {
      for (const [week, rows] of Array.from(excelByWeek.entries())) {
        const weekDate = new Date(`${week}T00:00:00`);
        const periodStart = isMonthly ? startOfMonth(weekDate) : weekDate;
        const periodKey = isMonthly ? format(periodStart, "yyyy-MM") : week;
        if (!periodMap.has(periodKey)) periodMap.set(periodKey, emptyPeriod(periodStart));
        const period = periodMap.get(periodKey)!;
        for (const row of rows) {
          const amt = Number(row.amount);
          if (amt >= 0) period.excelInByCategory[row.label] = (period.excelInByCategory[row.label] || 0) + amt;
          else {
            period.excelOutByCategory[row.label] = (period.excelOutByCategory[row.label] || 0) + Math.abs(amt);
            // Typed-forecast outflow labels flagged as must-pay (e.g. Payroll)
            // also count toward the must-pay-only ending balance.
            if (mustPayLabelSet.has(normalizeVendorKey(row.label)) || mustPayCategorySet.has(normalizeVendorKey(row.label))) {
              period.mustPayOut += Math.abs(amt);
              period.mustPayItems.push({ name: row.label, category: row.label, amount: Math.abs(amt), date: null, kind: "forecast" });
            }
          }
        }
      }
    }

    // Merge expected AR collections (from entered billings x collection curve)
    // ADDITIVELY as a forecast inflow line. In the monthly view each amount
    // lands in its month; in the weekly view it lands in the week containing
    // the 1st of that month.
    for (const [monthKey, amt] of Array.from(billingMonths.entries())) {
      if (!(amt > 0)) continue;
      const [y, mo] = monthKey.split("-").map(Number);
      // Same 2027+ cutoff by the collection's actual month: in the weekly view
      // a Jan 2027 collection would otherwise land in the week of Dec 27, 2026
      // and slip past the period-start filter, while the monthly view hides it.
      if (!showBeyond2026 && y > 2026) continue;
      const monthStart = new Date(y, mo - 1, 1);
      if (isMonthly) {
        const periodKey = monthKey;
        if (!periodMap.has(periodKey)) periodMap.set(periodKey, emptyPeriod(monthStart));
        const period = periodMap.get(periodKey)!;
        period.excelInByCategory["Expected AR Collections"] =
          (period.excelInByCategory["Expected AR Collections"] || 0) + amt;
      } else {
        // Weekly view: spread the month's collections across its weeks,
        // weighted by when customers actually pay (dollar-weighted avg
        // days-to-pay profile). Weeks already in the past fold into the
        // current week. Without uploaded payment history, fall back to the
        // week containing the 1st.
        const nowWk = weekStartKey(new Date());
        const shares = new Map<string, number>();
        if (payDayWeights.length > 0) {
          const daysInMonth = new Date(y, mo, 0).getDate();
          let totalWeight = 0;
          const byWeek = new Map<string, number>();
          for (const { day, weight } of payDayWeights) {
            if (!Number.isFinite(weight) || weight <= 0) continue;
            const d = Math.min(day, daysInMonth);
            let wk = weekStartKey(new Date(y, mo - 1, d));
            if (wk < nowWk) wk = nowWk;
            byWeek.set(wk, (byWeek.get(wk) || 0) + weight);
            totalWeight += weight;
          }
          if (totalWeight > 0) {
            for (const [wk, w] of Array.from(byWeek.entries())) {
              shares.set(wk, amt * (w / totalWeight));
            }
          }
        }
        if (shares.size === 0) {
          let wk = weekStartKey(monthStart);
          if (wk < nowWk) wk = nowWk;
          shares.set(wk, amt);
        }
        for (const [wk, share] of Array.from(shares.entries())) {
          const pStart = new Date(`${wk}T00:00:00`);
          if (!periodMap.has(wk)) periodMap.set(wk, emptyPeriod(pStart));
          const period = periodMap.get(wk)!;
          period.excelInByCategory["Expected AR Collections"] =
            (period.excelInByCategory["Expected AR Collections"] || 0) + share;
        }
      }
    }

    // Hide anything beyond 2026 unless the user opts in to see 2027+.
    const sortedPeriods = Array.from(periodMap.entries())
      .filter(([, period]) => showBeyond2026 || period.periodStart.getFullYear() <= 2026)
      .sort((a, b) => a[1].periodStart.getTime() - b[1].periodStart.getTime());

    let runningBalance = currentBalance;
    // Second cascading balance: what the bank looks like if ONLY must-pay
    // outflows are funded (all inflows still arrive as projected).
    let runningMustPay = currentBalance;
    return sortedPeriods.map(([, period]) => {
      const round = (v: number) => parseFloat(v.toFixed(2));
      const excelIn = Object.values(period.excelInByCategory).reduce((s, v) => s + v, 0);
      const excelOut = Object.values(period.excelOutByCategory).reduce((s, v) => s + v, 0);
      // All flows are additive now: AR + manual inflows + forecast inflows on the
      // money-in side, AP + manual outflows + forecast outflows on the money-out side.
      const totalIn = period.arIn + period.manualIn + excelIn;
      const totalOut = period.apOut + period.manualOut + excelOut;
      const net = totalIn - totalOut;
      const beginningBalance = runningBalance;
      runningBalance += net;
      const mustPayOut = period.mustPayOut;
      runningMustPay += totalIn - mustPayOut;
      const apByCategory: Record<string, number> = {};
      for (const [cat, amt] of Object.entries(period.apByCategory)) {
        apByCategory[cat] = round(amt);
      }
      const manualByCategory: Record<string, number> = {};
      for (const [cat, amt] of Object.entries(period.manualByCategory)) {
        manualByCategory[cat] = round(amt);
      }
      const manualInByCategory: Record<string, number> = {};
      for (const [cat, amt] of Object.entries(period.manualInByCategory)) {
        manualInByCategory[cat] = round(amt);
      }
      const excelInByCategory: Record<string, number> = {};
      for (const [cat, amt] of Object.entries(period.excelInByCategory)) {
        excelInByCategory[cat] = round(amt);
      }
      const excelOutByCategory: Record<string, number> = {};
      for (const [cat, amt] of Object.entries(period.excelOutByCategory)) {
        excelOutByCategory[cat] = round(amt);
      }
      return {
        periodStart: period.periodStart,
        periodLabel: isMonthly
          ? format(period.periodStart, "MMM yyyy")
          : format(period.periodStart, "MMM dd"),
        beginningBalance: round(beginningBalance),
        arIn: round(period.arIn),
        apOut: round(period.apOut),
        manualOut: round(period.manualOut),
        manualIn: round(period.manualIn),
        totalIn: round(totalIn),
        totalOut: round(totalOut),
        apByCategory,
        manualByCategory,
        manualInByCategory,
        apIdsByCategory: period.apIdsByCategory,
        apAmountsById: period.apAmountsById,
        arIds: period.arIds,
        excelIn: round(excelIn),
        excelOut: round(excelOut),
        excelInByCategory,
        excelOutByCategory,
        net: round(net),
        endingBalance: round(runningBalance),
        mustPayOut: round(mustPayOut),
        mustPayItems: period.mustPayItems,
        otherOut: round(totalOut - mustPayOut),
        endingMustPayBalance: round(runningMustPay),
      };
    });
  };

  // Full, unfiltered forecast — powers the summary metrics and projection chart.
  const forecastData = useMemo(
    () => computeForecast(""),
    [bankBalanceData, forecastEvents, viewMode, excelByWeek, showBeyond2026, billingCollectionsByMonth, payDayWeights, mustPayLabelSet, mustPayCategorySet],
  );

  // Chart-only series: when the 12-week toggle is on, the projection graph
  // shows the next 12 weeks (always weekly, regardless of the table view).
  const chartData = useMemo(
    () => (chart12Weeks ? computeForecast("", "weekly").slice(0, 12) : forecastData),
    [chart12Weeks, bankBalanceData, forecastEvents, excelByWeek, showBeyond2026, billingCollectionsByMonth, payDayWeights, forecastData, mustPayLabelSet, mustPayCategorySet],
  );

  // Forecast scoped to the selected vendor (if any) — powers only the breakdown
  // table. Falls back to the full forecast when no vendor is selected.
  const breakdownData = useMemo(
    () => (breakdownVendor ? computeForecast(normalizeVendorKey(breakdownVendor)) : forecastData),
    [bankBalanceData, forecastEvents, viewMode, excelByWeek, showBeyond2026, billingCollectionsByMonth, payDayWeights, breakdownVendor, forecastData, mustPayLabelSet, mustPayCategorySet],
  );

  // Three-week must-pay view for management: always weekly, first 3 periods.
  // Ending balance here counts ONLY must-pay outflows against inflows.
  const mustPayWeeks = useMemo(
    () => computeForecast("", "weekly").slice(0, 3),
    [bankBalanceData, forecastEvents, excelByWeek, showBeyond2026, billingCollectionsByMonth, payDayWeights, mustPayLabelSet, mustPayCategorySet],
  );

  // Plug vs. Actuals reconciliation: for each typed-forecast OUTFLOW line
  // (a "plug"), find actual AP bill outflows in the same week whose category
  // matches the plug's label (case-insensitive). Purely informational — the
  // forecast math stays additive; the user adjusts plugs manually.
  const plugReconRows = useMemo(() => {
    const weeklyRows = computeForecast("", "weekly");
    const apByWeek = new Map<string, Record<string, number>>();
    for (const row of weeklyRows) {
      apByWeek.set(format(row.periodStart, "yyyy-MM-dd"), row.apByCategory);
    }
    const apIdsByWeek = new Map<string, Record<string, number[]>>();
    for (const row of weeklyRows) {
      apIdsByWeek.set(format(row.periodStart, "yyyy-MM-dd"), row.apIdsByCategory);
    }
    const rows: Array<{ week: string; label: string; plug: number; actual: number; apIds: number[] }> = [];
    for (const [week, frs] of Array.from(excelByWeek.entries())) {
      const cats = apByWeek.get(week) || {};
      const catLookup = new Map(Object.entries(cats).map(([c, v]) => [c.trim().toLowerCase(), v]));
      const ids = apIdsByWeek.get(week) || {};
      const idsLookup = new Map(Object.entries(ids).map(([c, v]) => [c.trim().toLowerCase(), v]));
      for (const fr of frs) {
        const amt = Number(fr.amount);
        if (amt >= 0) continue; // plugs are outflow lines only
        const key = fr.label.trim().toLowerCase();
        rows.push({
          week,
          label: fr.label,
          plug: Math.abs(amt),
          actual: catLookup.get(key) || 0,
          apIds: idsLookup.get(key) || [],
        });
      }
    }
    rows.sort((a, b) => a.week.localeCompare(b.week) || a.label.localeCompare(b.label));
    return rows;
  }, [bankBalanceData, forecastEvents, excelByWeek, showBeyond2026, billingCollectionsByMonth, payDayWeights, mustPayLabelSet, mustPayCategorySet]);

  const breakdownVendorOptions = useMemo(() => {
    const seen = new Map<string, string>();
    apAgingData.forEach(ap => {
      const key = normalizeVendorKey(ap.vendorName);
      if (key && !seen.has(key)) seen.set(key, ap.vendorName.trim());
    });
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }, [apAgingData]);

  const summaryMetrics = useMemo(() => {
    const currentBalance = Number(bankBalanceData?.amount) || 0;
    const totalAR = arAgingData.reduce((sum, ar) => sum + Number(ar.amount), 0);
    // Bills marked paid are settled, so they are excluded from the AP total.
    const unpaidAp = apAgingData.filter(ap => !paidSet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`));
    // Partial payments reduce what's still owed on each bill.
    const totalAP = unpaidAp.reduce((sum, ap) => sum + Math.max(0, Number(ap.amount) - (partialMap.get(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`) || 0)), 0);
    const apBillCount = unpaidAp.length;
    const projectedBalance = forecastData.length > 0 ? forecastData[forecastData.length - 1].endingBalance : currentBalance;
    const lowPoint = forecastData.length > 0 ? Math.min(currentBalance, ...forecastData.map(d => d.endingBalance)) : currentBalance;
    return { currentBalance, totalAR, totalAP, apBillCount, projectedBalance, lowPoint };
  }, [bankBalanceData, arAgingData, apAgingData, forecastData, paidSet, partialMap]);

  const handleApFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      importApMutation.mutate(file);
      e.target.value = "";
    }
  };

  const handleArFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      importArMutation.mutate(file);
      e.target.value = "";
    }
  };

  const handleHistoryFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      importHistoryMutation.mutate(file);
      e.target.value = "";
    }
  };

  if (mustPayView) {
    const fmtMp = (n: number) => `$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2 })}${n < 0 ? "" : ""}`;
    const fmtSigned = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
    const mpWeeklyInflow = Number(mustPaySettingsData?.weeklyInflow ?? "875000") || 0;
    const mpOverrides = new Map(mustPayWeekInflowsData.map((w) => [w.weekStart, Number(w.amount)]));
    // Cascade using the conservative inflow (per-week override or default) instead of projected AR collections
    const mpRows: Array<{ weekKey: string; begin: number; inflow: number; isOverride: boolean; out: number; end: number }> = [];
    let mpRunning = mustPayWeeks.length > 0 ? mustPayWeeks[0].beginningBalance : 0;
    for (const p of mustPayWeeks) {
      const weekKey = format(p.periodStart, "yyyy-MM-dd");
      const override = mpOverrides.get(weekKey);
      const inflow = override !== undefined ? override : mpWeeklyInflow;
      const begin = mpRunning;
      const end = begin + inflow - p.mustPayOut;
      mpRows.push({ weekKey, begin, inflow, isOverride: override !== undefined, out: p.mustPayOut, end });
      mpRunning = end;
    }
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card px-6 py-4">
          <div className="flex items-center gap-4">
            <Link href="/">
              <Button variant="ghost" size="icon" data-testid="button-back">
                <ArrowLeft className="w-4 h-4" />
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold text-foreground">3-Week Must-Pay Forecast</h1>
              <p className="text-sm text-muted-foreground">Cash position covering only committed (must-pay) outflows for the next three weeks</p>
            </div>
          </div>
        </header>

        <main className="p-6 space-y-6">
          <Card className="p-6">
            {mustPayWeeks.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="text-no-must-pay-data">No forecast data yet. Import AP/AR data on the Cash Forecast page.</p>
            ) : (
              <Table data-testid="table-must-pay-forecast">
                <TableHeader>
                  <TableRow>
                    <TableHead className="min-w-[220px]"></TableHead>
                    {mustPayWeeks.map((p, i) => (
                      <TableHead key={i} className="text-right" data-testid={`head-mp-week-${i}`}>Week of {p.periodLabel}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow data-testid="row-mp-beginning">
                    <TableCell className="font-semibold">Beginning Balance</TableCell>
                    {mpRows.map((r, i) => (
                      <TableCell key={i} className={`text-right font-mono ${r.begin < 0 ? "text-destructive" : ""}`} data-testid={`cell-mp-begin-${i}`}>{fmtSigned(r.begin)}</TableCell>
                    ))}
                  </TableRow>
                  <TableRow data-testid="row-mp-inflows">
                    <TableCell className="font-semibold text-green-600 dark:text-green-400">
                      <span className="inline-flex items-center gap-1.5">
                        Weekly Inflows (conservative)
                        {!editingMpInflow && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-5 w-5"
                            onClick={() => {
                              setEditingMpInflow(true);
                              setMpInflowInput(String(mpWeeklyInflow));
                            }}
                            data-testid="button-edit-mp-inflow"
                          >
                            <Pencil className="w-3 h-3" />
                          </Button>
                        )}
                      </span>
                      {editingMpInflow && (
                        <div className="flex items-center gap-2 mt-1.5">
                          <Input
                            type="number"
                            min="0"
                            step="1000"
                            value={mpInflowInput}
                            onChange={(e) => setMpInflowInput(e.target.value)}
                            className="h-8 w-36 font-mono"
                            data-testid="input-mp-inflow"
                          />
                          <Button
                            size="sm"
                            className="h-8"
                            disabled={updateMpInflowMutation.isPending}
                            onClick={() => updateMpInflowMutation.mutate(mpInflowInput)}
                            data-testid="button-save-mp-inflow"
                          >
                            Save
                          </Button>
                          <Button size="sm" variant="ghost" className="h-8" onClick={() => setEditingMpInflow(false)} data-testid="button-cancel-mp-inflow">
                            Cancel
                          </Button>
                        </div>
                      )}
                    </TableCell>
                    {mpRows.map((r, i) => (
                      <TableCell key={i} className="text-right font-mono text-green-600 dark:text-green-400" data-testid={`cell-mp-in-${i}`}>
                        {editingMpWeek === r.weekKey ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <Input
                              type="number"
                              min="0"
                              step="1000"
                              value={mpWeekInput}
                              onChange={(e) => setMpWeekInput(e.target.value)}
                              className="h-8 w-32 font-mono text-right"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") updateMpWeekInflowMutation.mutate({ weekStart: r.weekKey, amount: mpWeekInput });
                                if (e.key === "Escape") setEditingMpWeek(null);
                              }}
                              data-testid={`input-mp-week-${i}`}
                            />
                            <Button
                              size="icon"
                              className="h-8 w-8"
                              disabled={updateMpWeekInflowMutation.isPending}
                              onClick={() => updateMpWeekInflowMutation.mutate({ weekStart: r.weekKey, amount: mpWeekInput })}
                              data-testid={`button-save-mp-week-${i}`}
                            >
                              <Check className="w-4 h-4" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setEditingMpWeek(null)} data-testid={`button-cancel-mp-week-${i}`}>
                              <X className="w-4 h-4" />
                            </Button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            {r.isOverride && (
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground"
                                title="Reset this week to the default amount"
                                onClick={() => updateMpWeekInflowMutation.mutate({ weekStart: r.weekKey, amount: "" })}
                                data-testid={`button-reset-mp-week-${i}`}
                              >
                                <Undo2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              className={`hover:underline underline-offset-2 ${r.isOverride ? "font-semibold" : ""}`}
                              title="Click to edit this week's inflow"
                              onClick={() => {
                                setEditingMpWeek(r.weekKey);
                                setMpWeekInput(String(r.inflow));
                              }}
                              data-testid={`button-edit-mp-week-${i}`}
                            >
                              {r.inflow > 0 ? fmtMp(r.inflow) : "$0.00"}
                            </button>
                          </span>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow data-testid="row-mp-outflows">
                    <TableCell className="font-semibold text-destructive">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        Must-Pay Outflows
                      </span>
                    </TableCell>
                    {mpRows.map((r, i) => (
                      <TableCell key={i} className="text-right font-mono text-destructive" data-testid={`cell-mp-out-${i}`}>
                        {r.out > 0 ? (
                          <button
                            type="button"
                            className="hover:underline underline-offset-2 cursor-pointer"
                            title="Click to see the must-pay items in this week"
                            onClick={() => setMpDrillIndex(i)}
                            data-testid={`button-mp-drill-${i}`}
                          >
                            {fmtMp(r.out)}
                          </button>
                        ) : "-"}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow className="border-t-2 bg-muted/30 font-semibold" data-testid="row-mp-ending">
                    <TableCell className="font-bold">Ending Balance</TableCell>
                    {mpRows.map((r, i) => (
                      <TableCell key={i} className={`text-right font-mono font-bold ${r.end >= 0 ? "text-foreground" : "text-destructive"}`} data-testid={`cell-mp-end-${i}`}>{fmtSigned(r.end)}</TableCell>
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            )}
            <p className="text-xs text-muted-foreground mt-4" data-testid="text-mp-note">
              Inflows use a conservative weekly assumption (default {fmtMp(mpWeeklyInflow)}, editable) instead of projected AR collections. Click any week's inflow amount to set a custom value for that week; bold amounts are custom (use the undo arrow to reset). Outflows include only items flagged as must-pay (individual bills, items, and whole categories such as Payroll) — click an outflow amount to see the items behind it. Remaining bills are tracked on the full Cash Forecast and are paid as cash allows.
            </p>
          </Card>
        </main>
        <Dialog open={mpDrillIndex !== null} onOpenChange={(open) => { if (!open) { setMpDrillIndex(null); setMpDrillSortByName(null); } }}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto" data-testid="dialog-mp-drilldown">
            {mpDrillIndex !== null && mustPayWeeks[mpDrillIndex] && (() => {
              const wk = mustPayWeeks[mpDrillIndex];
              const items = [...(wk.mustPayItems || [])].sort((a, b) =>
                mpDrillSortByName
                  ? (mpDrillSortByName === "asc" ? 1 : -1) * a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
                  : b.amount - a.amount
              );
              const kindLabel = { ap: "AP Bill", manual: "Manual/Card", forecast: "Forecast" } as const;
              return (
                <>
                  <DialogHeader>
                    <DialogTitle data-testid="text-mp-drilldown-title">Must-Pay Outflows — Week of {format(wk.periodStart, "MMM dd")}</DialogTitle>
                  </DialogHeader>
                  {items.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4">No must-pay items in this week.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>
                            <button
                              type="button"
                              className={`inline-flex items-center gap-1 hover:text-foreground ${mpDrillSortByName ? "text-foreground font-medium" : ""}`}
                              onClick={() => setMpDrillSortByName((d) => (d === "asc" ? "desc" : "asc"))}
                              title="Sort by name"
                              data-testid="sort-mp-drill-name"
                            >
                              Name
                              {mpDrillSortByName === null ? <ArrowUpDown className="w-3.5 h-3.5" /> : mpDrillSortByName === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                            </button>
                          </TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Pay Date</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {items.map((item, idx) => (
                          <TableRow key={idx} data-testid={`row-mp-drill-item-${idx}`}>
                            <TableCell className="text-sm font-medium">{item.name}</TableCell>
                            <TableCell className="text-sm">{item.category}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className="text-[10px]">{kindLabel[item.kind]}</Badge>
                            </TableCell>
                            <TableCell className="text-sm">{item.date ? format(item.date, "MMM dd, yyyy") : "—"}</TableCell>
                            <TableCell className="text-right font-mono text-sm">{fmtMp(item.amount)}</TableCell>
                          </TableRow>
                        ))}
                        <TableRow className="border-t-2 font-semibold bg-muted/30">
                          <TableCell colSpan={4}>Total Must-Pay</TableCell>
                          <TableCell className="text-right font-mono" data-testid="text-mp-drill-total">{fmtMp(items.reduce((s, it) => s + it.amount, 0))}</TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  )}
                </>
              );
            })()}
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card px-6 py-4">
        <div className="flex items-center gap-4">
          <Link href="/">
            <Button variant="ghost" size="icon" data-testid="button-back">
              <ArrowLeft className="w-4 h-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-foreground">Cash Forecast</h1>
            <p className="text-sm text-muted-foreground">AP/AR-driven cash flow projection</p>
          </div>
          {entitiesData.length > 1 && (
            <div className="ml-auto flex items-center gap-2">
              <Label className="text-xs text-muted-foreground whitespace-nowrap">Entity</Label>
              <Select
                value={entityFilter === "all" ? "all" : String(entityFilter)}
                onValueChange={(v) => setEntityFilter(v === "all" ? "all" : parseInt(v))}
              >
                <SelectTrigger className="w-56 h-9" data-testid="select-entity-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All entities</SelectItem>
                  {activeEntities.map((e) => (
                    <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </header>

      <main className="p-6 space-y-6">
        {/* Bank Balance + Summary Row */}
        <div className="grid gap-4 md:grid-cols-4">
          <Card className="p-4">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2 text-muted-foreground">
                <DollarSign className="w-4 h-4" />
                <span className="text-sm">Current Bank Balance</span>
              </div>
              {/* In the all-entities view with multiple entities the number shown is a
                  SUM — editing it directly would corrupt one entity's balance, so the
                  aggregate editor is hidden and the per-entity editors below are used. */}
              {!editingBalance && !(entityFilter === "all" && entitiesData.length > 1) && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={() => {
                    setEditingBalance(true);
                    setBalanceInput(bankBalanceData?.amount || "0");
                  }}
                  data-testid="button-edit-balance"
                >
                  <Edit2 className="w-3 h-3" />
                </Button>
              )}
            </div>
            {editingBalance ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  value={balanceInput}
                  onChange={(e) => setBalanceInput(e.target.value)}
                  className="h-8 text-lg font-bold"
                  data-testid="input-bank-balance"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter") updateBalanceMutation.mutate({ amount: balanceInput, entityId: entityScopeForWrite });
                    if (e.key === "Escape") setEditingBalance(false);
                  }}
                />
                <Button size="icon" className="h-8 w-8" onClick={() => updateBalanceMutation.mutate({ amount: balanceInput, entityId: entityScopeForWrite })} data-testid="button-save-balance">
                  <Check className="w-4 h-4" />
                </Button>
                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setEditingBalance(false)} data-testid="button-cancel-balance">
                  <X className="w-4 h-4" />
                </Button>
              </div>
            ) : (
              <>
                <p className="text-2xl font-bold text-foreground" data-testid="text-bank-balance">
                  ${Number(bankBalanceData?.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
                {bankBalanceData?.updatedAt && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Updated {format(new Date(bankBalanceData.updatedAt), "MMM d, yyyy h:mm a")}
                  </p>
                )}
              </>
            )}
            {entityFilter === "all" && entitiesData.length > 1 && (
              <div className="mt-3 space-y-1 border-t pt-2">
                {activeEntities.map((e) => {
                  const scopeId = e.id === defaultEntityId ? 0 : e.id;
                  const row = bankBalancesData.find((b) => b.entityId === scopeId);
                  const isEditing = editingEntityBalanceId === scopeId;
                  return (
                    <div key={e.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted-foreground truncate">{e.name}</span>
                      {isEditing ? (
                        <span className="flex items-center gap-1">
                          <Input
                            type="number"
                            value={entityBalanceInput}
                            onChange={(ev) => setEntityBalanceInput(ev.target.value)}
                            className="h-6 w-28 text-xs"
                            autoFocus
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") updateBalanceMutation.mutate({ amount: entityBalanceInput, entityId: scopeId });
                              if (ev.key === "Escape") setEditingEntityBalanceId(null);
                            }}
                            data-testid={`input-entity-balance-${e.id}`}
                          />
                          <Button size="icon" className="h-6 w-6" onClick={() => updateBalanceMutation.mutate({ amount: entityBalanceInput, entityId: scopeId })} data-testid={`button-save-entity-balance-${e.id}`}>
                            <Check className="w-3 h-3" />
                          </Button>
                        </span>
                      ) : (
                        <button
                          className="font-medium tabular-nums hover:underline"
                          onClick={() => { setEditingEntityBalanceId(scopeId); setEntityBalanceInput(row?.amount || "0"); }}
                          data-testid={`button-edit-entity-balance-${e.id}`}
                        >
                          ${Number(row?.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <div className="flex items-center gap-2 text-muted-foreground mb-1">
              <FileSpreadsheet className="w-4 h-4" />
              <span className="text-sm">Total AR Outstanding</span>
            </div>
            <p className="text-2xl font-bold text-foreground" data-testid="text-total-ar">
              ${summaryMetrics.totalAR.toLocaleString(undefined, { minimumFractionDigits: 2 })}
            </p>
            <p className="text-xs text-muted-foreground mt-1">{arAgingData.length} invoices</p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center gap-2 text-muted-foreground mb-1">
              <CalendarDays className="w-4 h-4" />
              <span className="text-sm">Total AP Outstanding</span>
            </div>
            <p className="text-2xl font-bold text-destructive" data-testid="text-total-ap">
              ${summaryMetrics.totalAP.toLocaleString(undefined, { minimumFractionDigits: 2 })}
            </p>
            <p className="text-xs text-muted-foreground mt-1">{summaryMetrics.apBillCount} bills</p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center gap-2 text-muted-foreground mb-1">
              <TrendingUp className="w-4 h-4" />
              <span className="text-sm">Projected End Balance</span>
            </div>
            <p className={`text-2xl font-bold ${summaryMetrics.projectedBalance >= 0 ? "text-foreground" : "text-destructive"}`} data-testid="text-projected-balance">
              ${summaryMetrics.projectedBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
            </p>
            {forecastData.length > 0 && (
              <p className={`text-xs mt-1 ${summaryMetrics.lowPoint >= 0 ? "text-muted-foreground" : "text-destructive"}`}>
                Low: ${summaryMetrics.lowPoint.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </p>
            )}
          </Card>
        </div>

        {/* Cash Forecast Chart */}
        {forecastData.length > 0 && (
          <Card className="p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-muted-foreground" />
                <h3 className="text-lg font-semibold">Cash Flow Projection</h3>
              </div>
              <div className="flex items-center border rounded-lg overflow-hidden" data-testid="toggle-view-mode">
                <Button
                  variant={viewMode === "weekly" && !chart12Weeks ? "default" : "ghost"}
                  size="sm"
                  onClick={() => { setViewMode("weekly"); setChart12Weeks(false); }}
                  className="rounded-none"
                  data-testid="button-view-weekly"
                >
                  Weekly
                </Button>
                <Button
                  variant={viewMode === "monthly" && !chart12Weeks ? "default" : "ghost"}
                  size="sm"
                  onClick={() => { setViewMode("monthly"); setChart12Weeks(false); }}
                  className="rounded-none"
                  data-testid="button-view-monthly"
                >
                  Monthly
                </Button>
                <Button
                  variant={chart12Weeks ? "default" : "ghost"}
                  size="sm"
                  onClick={() => setChart12Weeks((v) => !v)}
                  className="rounded-none"
                  data-testid="button-view-12-weeks"
                >
                  12 Weeks
                </Button>
              </div>
              <Button
                variant={showBeyond2026 ? "default" : "outline"}
                size="sm"
                onClick={() => setShowBeyond2026((v) => !v)}
                data-testid="button-toggle-beyond-2026"
              >
                {showBeyond2026 ? "Hide 2027+" : "Show 2027+"}
              </Button>
            </div>
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="periodLabel" stroke="hsl(var(--muted-foreground))" />
                  <YAxis
                    tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`}
                    stroke="hsl(var(--muted-foreground))"
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                    formatter={(value: number, name: string) => [
                      `$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
                      name,
                    ]}
                  />
                  <Legend />
                  <ReferenceLine y={0} stroke="hsl(var(--destructive))" strokeDasharray="3 3" label="Zero" />
                  <Line
                    type="monotone"
                    dataKey="endingBalance"
                    name="Projected Balance"
                    stroke="hsl(var(--primary))"
                    strokeWidth={2}
                    dot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        )}

        {/* Forecast Breakdown Table - Transposed (rows = categories, columns = periods) */}
        {forecastData.length > 0 && (
          <Card className="p-6">
            <div className="flex items-center gap-2 mb-4">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => setCollapsedSections((prev) => prev.size >= BREAKDOWN_SECTIONS.length ? new Set() : new Set(BREAKDOWN_SECTIONS))}
                aria-label={collapsedSections.size >= BREAKDOWN_SECTIONS.length ? "Expand all categories" : "Collapse all categories"}
                data-testid="button-toggle-breakdown-collapse"
              >
                {collapsedSections.size >= BREAKDOWN_SECTIONS.length ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </Button>
              <h3 className="text-lg font-semibold" data-testid="text-breakdown-title">{viewMode === "monthly" ? "Monthly" : "Weekly"} Forecast Breakdown</h3>
              <div className="ml-auto flex items-center gap-2">
                <Filter className="w-4 h-4 text-muted-foreground" />
                <Select value={breakdownVendor || "__all__"} onValueChange={(val) => setBreakdownVendor(val === "__all__" ? "" : val)}>
                  <SelectTrigger className="w-[220px] h-9" data-testid="select-breakdown-vendor">
                    <SelectValue placeholder="All vendors" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All vendors</SelectItem>
                    {breakdownVendorOptions.map((v) => (
                      <SelectItem key={v} value={v}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {breakdownVendor && (
                  <Button variant="ghost" size="sm" className="h-9" onClick={() => setBreakdownVendor("")} data-testid="button-clear-breakdown-vendor">
                    <X className="w-4 h-4" />
                  </Button>
                )}
              </div>
            </div>
            {breakdownVendor && (
              <p className="text-sm text-muted-foreground mb-3" data-testid="text-breakdown-vendor-active">
                Showing forecasted payments for <span className="font-medium text-foreground">{breakdownVendor}</span> only.
              </p>
            )}
            {breakdownData.length === 0 ? (
              <div className="text-sm text-muted-foreground py-8 text-center border rounded-lg" data-testid="text-breakdown-empty">
                No forecasted payments for this vendor in the selected period.
              </div>
            ) : (
            <div className="w-full">
              {(() => {
                const fmt = (v: number) => `$${v.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
                // Outflow categories blend AP bills with typed forecast outflows,
                // so a forecast-only category still gets its own row.
                const allApCats = Array.from(
                  new Set(breakdownData.flatMap(p => [
                    ...Object.keys(p.apByCategory),
                    ...Object.keys(p.excelOutByCategory),
                    ...Object.keys(p.manualByCategory),
                  ]))
                ).sort((a, b) => a === "Uncategorized" ? 1 : b === "Uncategorized" ? -1 : a.localeCompare(b));
                const allManualInCats = Array.from(
                  new Set(breakdownData.flatMap(p => Object.keys(p.manualInByCategory)))
                ).sort();
                // Row totals across all periods currently shown.
                const sum = (fn: (p: typeof breakdownData[number]) => number) =>
                  breakdownData.reduce((acc, p) => acc + fn(p), 0);
                const totalCellCls = "text-right font-mono border-l-2 bg-muted/20 font-semibold";
                return (
              <div className="relative max-h-[70vh] overflow-auto border rounded-lg">
              <table className="w-full caption-bottom text-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead className="sticky left-0 top-0 bg-background z-30 min-w-[200px]">Category</TableHead>
                    {breakdownData.map((p, i) => (
                      <TableHead key={i} className="text-right min-w-[120px] sticky top-0 bg-background z-20">
                        <div>{p.periodLabel}</div>
                      </TableHead>
                    ))}
                    <TableHead className="text-right min-w-[130px] sticky top-0 bg-background z-20 border-l-2 font-semibold" data-testid="header-total-column">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!breakdownVendor && (
                  <TableRow className="bg-muted/30 font-semibold" data-testid="row-beginning-balance">
                    <TableCell className="sticky left-0 bg-muted/30 z-10">Beginning Balance</TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className={`text-right font-mono ${p.beginningBalance >= 0 ? "text-foreground" : "text-destructive"}`}>
                        {fmt(p.beginningBalance)}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} ${breakdownData[0].beginningBalance >= 0 ? "text-foreground" : "text-destructive"}`} data-testid="total-beginning-balance">{fmt(breakdownData[0].beginningBalance)}</TableCell>
                  </TableRow>
                  )}

                  {/* ===== TOTAL INFLOWS ===== */}
                  <TableRow className="border-t-2 bg-muted/30 font-semibold" data-testid="row-inflows-total">
                    <TableCell className="sticky left-0 bg-muted/30 z-10 text-foreground">
                      <button type="button" onClick={() => toggleSection("inflows")} className="inline-flex items-center gap-1 hover:opacity-70" data-testid="button-collapse-inflows">
                        {collapsedSections.has("inflows") ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        <span>+ Total Inflows</span>
                      </button>
                    </TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className="text-right font-mono text-foreground font-semibold">
                        {p.totalIn > 0 ? fmt(p.totalIn) : "-"}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} text-foreground`} data-testid="total-inflows">{fmt(sum(p => p.totalIn))}</TableCell>
                  </TableRow>

                  {!collapsedSections.has("inflows") && (
                    <>
                      {!breakdownVendor && (
                      <TableRow data-testid="row-ar-collections">
                        <TableCell className="sticky left-0 bg-background z-10 pl-8 text-foreground font-medium">AR Collections</TableCell>
                        {breakdownData.map((p, i) => {
                          const arTotal = p.arIn + p.excelIn;
                          const clickable = p.arIds.length > 0 || p.excelIn > 0;
                          return (
                          <TableCell
                            key={i}
                            className={`text-right font-mono text-foreground ${clickable ? "cursor-pointer hover:bg-accent/50 transition-colors" : ""}`}
                            onClick={() => { if (clickable) { setDrilldownType("ar"); setDrilldownCategory(null); setDrilldownPeriodIndex(i); setDrilldownEditId(null); } }}
                            data-testid={`cell-ar-${i}`}
                          >
                            {arTotal > 0 ? fmt(arTotal) : "-"}
                          </TableCell>
                          );
                        })}
                        <TableCell className={`${totalCellCls} text-foreground`} data-testid="total-ar-collections">{fmt(sum(p => p.arIn + p.excelIn))}</TableCell>
                      </TableRow>
                      )}

                      {allManualInCats.length > 0 && (
                        <>
                          <TableRow className="bg-muted/10" data-testid="row-manual-in-total">
                            <TableCell className="sticky left-0 bg-muted/10 z-10 text-foreground font-medium">
                              <button type="button" onClick={() => toggleSection("manualIn")} className="inline-flex items-center gap-1 pl-6 hover:opacity-70" data-testid="button-collapse-manual-in">
                                {collapsedSections.has("manualIn") ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                <span>Recurring Inflows</span>
                              </button>
                            </TableCell>
                            {breakdownData.map((p, i) => (
                              <TableCell key={i} className="text-right font-mono text-foreground font-medium">
                                {p.manualIn > 0 ? fmt(p.manualIn) : "-"}
                              </TableCell>
                            ))}
                            <TableCell className={`${totalCellCls} text-foreground`} data-testid="total-recurring-inflows">{fmt(sum(p => p.manualIn))}</TableCell>
                          </TableRow>
                          {!collapsedSections.has("manualIn") && allManualInCats.map(cat => (
                            <TableRow key={`manual-in-${cat}`} data-testid={`row-manual-in-cat-${cat}`}>
                              <TableCell className="sticky left-0 bg-background z-10 pl-14 text-muted-foreground text-sm">{cat}</TableCell>
                              {breakdownData.map((p, i) => (
                                <TableCell key={i} className="text-right font-mono text-foreground text-sm">
                                  {p.manualInByCategory[cat] ? fmt(p.manualInByCategory[cat]) : "-"}
                                </TableCell>
                              ))}
                              <TableCell className={`${totalCellCls} text-foreground text-sm`} data-testid={`total-manual-in-${cat}`}>{fmt(sum(p => p.manualInByCategory[cat] || 0))}</TableCell>
                            </TableRow>
                          ))}
                        </>
                      )}

                    </>
                  )}

                  {/* ===== TOTAL OUTFLOWS ===== */}
                  <TableRow className="border-t-2 bg-muted/30 font-semibold" data-testid="row-outflows-total">
                    <TableCell className="sticky left-0 bg-muted/30 z-10 text-destructive">
                      <button type="button" onClick={() => toggleSection("outflows")} className="inline-flex items-center gap-1 hover:opacity-70" data-testid="button-collapse-outflows">
                        {collapsedSections.has("outflows") ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        <span>- Total Outflows</span>
                      </button>
                    </TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className="text-right font-mono text-destructive font-semibold">
                        {p.totalOut > 0 ? fmt(p.totalOut) : "-"}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} text-destructive`} data-testid="total-outflows">{fmt(sum(p => p.totalOut))}</TableCell>
                  </TableRow>

                  {/* Must-pay vs other split of the outflows */}
                  <TableRow data-testid="row-must-pay-outflows">
                    <TableCell className="sticky left-0 bg-background z-10 pl-6 text-sm font-medium text-destructive">
                      <span className="inline-flex items-center gap-1">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Must-Pay Outflows
                      </span>
                    </TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className="text-right font-mono text-destructive text-sm" data-testid={`cell-must-pay-out-${i}`}>
                        {p.mustPayOut > 0 ? fmt(p.mustPayOut) : "-"}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} text-destructive text-sm`} data-testid="total-must-pay-outflows">{fmt(sum(p => p.mustPayOut))}</TableCell>
                  </TableRow>
                  <TableRow data-testid="row-other-outflows">
                    <TableCell className="sticky left-0 bg-background z-10 pl-6 text-sm text-muted-foreground">Other Outflows (pay if cash allows)</TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className="text-right font-mono text-muted-foreground text-sm" data-testid={`cell-other-out-${i}`}>
                        {p.otherOut > 0 ? fmt(p.otherOut) : "-"}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} text-muted-foreground text-sm`} data-testid="total-other-outflows">{fmt(sum(p => p.otherOut))}</TableCell>
                  </TableRow>

                  {!collapsedSections.has("outflows") && (
                    <>
                      <TableRow className="bg-muted/10" data-testid="row-ap-total">
                        <TableCell className="sticky left-0 bg-muted/10 z-10 text-destructive font-medium">
                          {allApCats.length > 0 ? (
                            <button type="button" onClick={() => toggleSection("ap")} className="inline-flex items-center gap-1 pl-6 hover:opacity-70" data-testid="button-collapse-ap">
                              {collapsedSections.has("ap") ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              <span>AP &amp; Forecast Outflows</span>
                            </button>
                          ) : (
                            <span className="pl-6">AP &amp; Forecast Outflows</span>
                          )}
                        </TableCell>
                        {breakdownData.map((p, i) => {
                          const allApIds = Object.values(p.apIdsByCategory).flat();
                          const apTotal = p.apOut + p.excelOut + p.manualOut;
                          const clickable = allApIds.length > 0 || p.excelOut > 0 || p.manualOut > 0;
                          return (
                          <TableCell
                            key={i}
                            className={`text-right font-mono text-destructive font-medium ${clickable ? "cursor-pointer hover:bg-accent/50 transition-colors" : ""}`}
                            onClick={() => { if (clickable) { setDrilldownType("ap"); setDrilldownCategory("__all__"); setDrilldownPeriodIndex(i); setDrilldownEditId(null); } }}
                            data-testid={`cell-ap-total-${i}`}
                          >
                            {apTotal > 0 ? fmt(apTotal) : "-"}
                          </TableCell>
                          );
                        })}
                        <TableCell className={`${totalCellCls} text-destructive`} data-testid="total-ap-outflows">{fmt(sum(p => p.apOut + p.excelOut + p.manualOut))}</TableCell>
                      </TableRow>

                      {!collapsedSections.has("ap") && allApCats.map(cat => {
                        const catFlagged = mustPayCategorySet.has(normalizeVendorKey(cat));
                        return (
                        <TableRow key={`ap-${cat}`} data-testid={`row-ap-cat-${cat}`}>
                          <TableCell className="sticky left-0 bg-background z-10 pl-14 text-muted-foreground text-sm">
                            <div className="flex items-center gap-1.5">
                              <span>{cat}</span>
                              <Button
                                size="icon"
                                variant="ghost"
                                className={`h-5 w-5 ${catFlagged ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/50"}`}
                                title={catFlagged ? "This whole category is must-pay. Click to unflag." : "Flag every outflow in this category as must-pay"}
                                onClick={(e) => { e.stopPropagation(); toggleMustPayCategory(cat); }}
                                disabled={toggleMustPayCategoryMutation.isPending}
                                data-testid={`button-must-pay-cat-${cat}`}
                              >
                                <ShieldAlert className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                          {breakdownData.map((p, i) => {
                            const ids = p.apIdsByCategory[cat] || [];
                            const catTotal = (p.apByCategory[cat] || 0) + (p.excelOutByCategory[cat] || 0) + (p.manualByCategory[cat] || 0);
                            const clickable = ids.length > 0 || (p.excelOutByCategory[cat] || 0) > 0 || (p.manualByCategory[cat] || 0) > 0;
                            return (
                            <TableCell
                              key={i}
                              className={`text-right font-mono text-destructive text-sm ${clickable ? "cursor-pointer hover:bg-accent/50 transition-colors" : ""}`}
                              onClick={() => { if (clickable) { setDrilldownType("ap"); setDrilldownCategory(cat); setDrilldownPeriodIndex(i); setDrilldownEditId(null); } }}
                              data-testid={`cell-ap-cat-${cat}-${i}`}
                            >
                              {catTotal ? fmt(catTotal) : "-"}
                            </TableCell>
                            );
                          })}
                          <TableCell className={`${totalCellCls} text-destructive text-sm`} data-testid={`total-ap-cat-${cat}`}>{fmt(sum(p => (p.apByCategory[cat] || 0) + (p.excelOutByCategory[cat] || 0) + (p.manualByCategory[cat] || 0)))}</TableCell>
                        </TableRow>
                        );
                      })}

                    </>
                  )}

                  {!breakdownVendor && (
                  <TableRow className="border-t-2 bg-muted/30 font-semibold" data-testid="row-cash-burn">
                    <TableCell className="sticky left-0 bg-muted/30 z-10">{viewMode === "monthly" ? "Monthly" : "Weekly"} Cash Burn (Inflows − Outflows)</TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className={`text-right font-mono font-bold ${p.net >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive"}`} data-testid={`cell-cash-burn-${i}`}>
                        {fmt(p.net)}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} font-bold ${sum(p => p.net) >= 0 ? "text-green-600 dark:text-green-400" : "text-destructive"}`} data-testid="total-cash-burn">{fmt(sum(p => p.net))}</TableCell>
                  </TableRow>
                  )}

                  {!breakdownVendor && (
                  <TableRow className="border-t-2 bg-muted/30 font-semibold" data-testid="row-ending-balance">
                    <TableCell className="sticky left-0 bg-muted/30 z-10">Ending Balance</TableCell>
                    {breakdownData.map((p, i) => (
                      <TableCell key={i} className={`text-right font-mono font-bold ${p.endingBalance >= 0 ? "text-foreground" : "text-destructive"}`}>
                        {fmt(p.endingBalance)}
                      </TableCell>
                    ))}
                    <TableCell className={`${totalCellCls} font-bold ${breakdownData[breakdownData.length - 1].endingBalance >= 0 ? "text-foreground" : "text-destructive"}`} data-testid="total-ending-balance">{fmt(breakdownData[breakdownData.length - 1].endingBalance)}</TableCell>
                  </TableRow>
                  )}

                </TableBody>
              </table>
              </div>
                );
              })()}
            </div>
            )}
          </Card>
        )}

        {/* Expected Billings & Collection Curve */}
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCollapsedCards(allCardsCollapsed ? new Set() : new Set(SECTION_CARDS))}
            data-testid="button-toggle-all-sections"
          >
            {allCardsCollapsed ? <ChevronDown className="w-4 h-4 mr-2" /> : <ChevronRight className="w-4 h-4 mr-2" />}
            {allCardsCollapsed ? "Expand all sections below" : "Collapse all sections below"}
          </Button>
        </div>

        {/* Entities management */}
        <Card className={sectionCardCls("entities")}>
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <CardChevron id="entities" />
              <h3 className="text-lg font-semibold" data-testid="text-entities-title">Entities</h3>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => syncEntitiesMutation.mutate()}
              disabled={syncEntitiesMutation.isPending}
              data-testid="button-sync-entities"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${syncEntitiesMutation.isPending ? "animate-spin" : ""}`} />
              {syncEntitiesMutation.isPending ? "Syncing..." : "Sync from Ramp"}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground mb-4">
            Cash is tracked per entity. Ramp bills are assigned automatically; AR customers, cards,
            manual items, billings and balances can be assigned below. "All entities" rolls everything up.
          </p>
          <div className="flex items-end gap-2 mb-3">
            <div className="flex-1 max-w-xs">
              <Label className="text-xs text-muted-foreground">New entity name</Label>
              <Input
                value={newEntityName}
                onChange={(e) => setNewEntityName(e.target.value)}
                placeholder="e.g., New Subsidiary LLC"
                onKeyDown={(e) => { if (e.key === "Enter" && newEntityName.trim()) createEntityMutation.mutate(newEntityName.trim()); }}
                data-testid="input-new-entity-name"
              />
            </div>
            <Button
              size="sm"
              disabled={!newEntityName.trim() || createEntityMutation.isPending}
              onClick={() => createEntityMutation.mutate(newEntityName.trim())}
              data-testid="button-add-entity"
            >
              <Plus className="w-4 h-4 mr-1" /> Add
            </Button>
          </div>
          {entitiesData.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Entity</TableHead>
                    <TableHead>Ramp link</TableHead>
                    <TableHead className="text-right">Bank balance</TableHead>
                    <TableHead>Active</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...entitiesData].sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name)).map((e) => {
                    const scopeId = e.id === defaultEntityId ? 0 : e.id;
                    const bal = bankBalancesData.find((b) => b.entityId === scopeId);
                    return (
                      <TableRow key={e.id} data-testid={`entity-row-${e.id}`}>
                        <TableCell className="font-medium">
                          {e.name}{e.isDefault && <span className="ml-2 text-xs text-muted-foreground">(default)</span>}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{e.rampEntityId ? "Linked to Ramp" : "Manual"}</TableCell>
                        <TableCell className="text-right font-mono">
                          ${Number(bal?.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell>
                          <Checkbox
                            checked={e.active}
                            disabled={e.isDefault || updateEntityMutation.isPending}
                            onCheckedChange={(checked) => updateEntityMutation.mutate({ id: e.id, active: checked === true })}
                            data-testid={`checkbox-entity-active-${e.id}`}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        <Card className={sectionCardCls("billings")}>
          <div className="flex items-center gap-2 mb-1">
            <CardChevron id="billings" />
            <CalendarDays className="w-5 h-5 text-muted-foreground" />
            <h3 className="text-lg font-semibold" data-testid="text-expected-billings-title">Expected Billings &amp; AR Collections</h3>
          </div>
          <p className="text-sm text-muted-foreground mb-4">
            Enter how much you expect to bill each month and what percent gets collected in each following month.
            The computed collections flow into the forecast below as "Expected AR Collections" inflows.
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Collection curve */}
            <div>
              <h4 className="text-sm font-medium mb-2">Collection % by month</h4>
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: 12 }, (_, i) => {
                  const saved = collectionRatesData.find((r) => r.monthOffset === i);
                  const value = rateDraft[i] ?? (saved ? String(Number(saved.percent)) : "");
                  return (
                    <div key={i}>
                      <Label className="text-xs text-muted-foreground">
                        {i === 0 ? "Billing month" : i === 1 ? "1 month later" : `${i} months later`}
                      </Label>
                      <div className="relative">
                        <Input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          placeholder="0"
                          value={value}
                          onChange={(e) => { setRateDraft((prev) => ({ ...prev, [i]: e.target.value })); setRatesDirty(true); }}
                          className="pr-7"
                          data-testid={`input-collection-rate-${i}`}
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {(() => {
                const total = Array.from({ length: 12 }, (_, i) => {
                  const saved = collectionRatesData.find((r) => r.monthOffset === i);
                  const v = rateDraft[i] ?? (saved ? String(Number(saved.percent)) : "");
                  const n = parseFloat(v);
                  return Number.isFinite(n) ? n : 0;
                }).reduce((s, v) => s + v, 0);
                return (
                  <div className={`mt-2 text-sm ${total > 100 ? "text-destructive" : "text-muted-foreground"}`} data-testid="text-collection-rate-total">
                    Total: {total.toFixed(0)}% {total > 100 ? "— can't exceed 100%" : total < 100 && total > 0 ? `(${(100 - total).toFixed(0)}% assumed uncollected)` : ""}
                  </div>
                );
              })()}
              <Button
                size="sm"
                className="mt-3"
                disabled={!ratesDirty || saveRatesMutation.isPending}
                onClick={() => {
                  const rates = Array.from({ length: 12 }, (_, i) => {
                    const saved = collectionRatesData.find((r) => r.monthOffset === i);
                    const v = rateDraft[i] ?? (saved ? String(Number(saved.percent)) : "");
                    const n = parseFloat(v);
                    return { monthOffset: i, percent: Number.isFinite(n) ? n : 0 };
                  });
                  saveRatesMutation.mutate(rates);
                }}
                data-testid="button-save-collection-rates"
              >
                {saveRatesMutation.isPending ? "Saving..." : "Save Percentages"}
              </Button>
            </div>

            {/* Billings entry + list */}
            <div>
              <h4 className="text-sm font-medium mb-2">Expected billings by month</h4>
              <div className="flex items-end gap-2 mb-3">
                <div>
                  <Label className="text-xs text-muted-foreground">Month</Label>
                  <Input
                    type="month"
                    value={billingMonthInput}
                    onChange={(e) => setBillingMonthInput(e.target.value)}
                    data-testid="input-billing-month"
                  />
                </div>
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground">Expected billings ($)</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={billingAmountInput}
                    onChange={(e) => setBillingAmountInput(e.target.value)}
                    data-testid="input-billing-amount"
                  />
                </div>
                {entitiesData.length > 1 && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Entity</Label>
                    <Select value={billingEntityId || String(defaultEntityId)} onValueChange={(v) => setBillingEntityId(v)}>
                      <SelectTrigger className="w-40" data-testid="select-billing-entity">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {activeEntities.map((e) => (
                          <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <Button
                  size="sm"
                  disabled={!billingMonthInput || billingAmountInput === "" || saveBillingMutation.isPending}
                  onClick={() => saveBillingMutation.mutate({ month: billingMonthInput, amount: billingAmountInput })}
                  data-testid="button-add-billing"
                >
                  <Plus className="w-4 h-4 mr-1" /> Save
                </Button>
              </div>
              {expectedBillingsData.length > 0 ? (
                <div className="border rounded-lg overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Month</TableHead>
                        {entitiesData.length > 1 && <TableHead>Entity</TableHead>}
                        <TableHead className="text-right">Billings</TableHead>
                        <TableHead className="w-10"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {expectedBillingsData.map((b) => (
                        <TableRow key={b.id} data-testid={`row-billing-${b.id}`}>
                          <TableCell>{format(new Date(`${b.month}-01T00:00:00`), "MMM yyyy")}</TableCell>
                          {entitiesData.length > 1 && (
                            <TableCell className="text-xs text-muted-foreground">{entityNameById.get(resolveEntityId(b.entityId)) || "—"}</TableCell>
                          )}
                          <TableCell className="text-right">${Number(b.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                          <TableCell>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => deleteBillingMutation.mutate(b.id)}
                              data-testid={`button-delete-billing-${b.id}`}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No expected billings entered yet.</p>
              )}
              {billingCollectionsByMonth.size > 0 && (
                <div className="mt-4">
                  <h4 className="text-sm font-medium mb-2">Computed AR collections</h4>
                  <div className="border rounded-lg overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Collection month</TableHead>
                          <TableHead className="text-right">Expected inflow</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {Array.from(billingCollectionsByMonth.entries())
                          .sort((a, b) => a[0].localeCompare(b[0]))
                          .map(([month, amt]) => (
                            <TableRow key={month} data-testid={`row-collection-${month}`}>
                              <TableCell>{format(new Date(`${month}-01T00:00:00`), "MMM yyyy")}</TableCell>
                              <TableCell className="text-right">${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
              {expectedBillingsData.length > 0 && collectionRatesData.length === 0 && (
                <p className="mt-3 text-sm text-amber-600 dark:text-amber-500">
                  Set and save collection percentages on the left so these billings can flow into the forecast.
                </p>
              )}
            </div>
          </div>
        </Card>

        {/* Long-term forecast from Excel */}
        <Card className={sectionCardCls("excel")}>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-2">
              <span className="mt-1"><CardChevron id="excel" /></span>
              <FileSpreadsheet className="w-5 h-5 text-muted-foreground mt-0.5" />
              <div>
                <h3 className="text-lg font-semibold">Weekly Forecast (from Excel)</h3>
                <p className="text-sm text-muted-foreground max-w-2xl mt-1">
                  Paste your forecast by week. Any week you add here is added on top of your
                  invoices in the <span className="font-medium">weekly</span> view, and rolled up into
                  each month in the <span className="font-medium">monthly</span> view. Weeks you leave out stay invoice-based.
                </p>
                {monthlyForecastsData.length > 0 && (
                  <p className="text-sm mt-2 text-primary" data-testid="text-forecast-status">
                    {monthlyForecastsData.length} forecast values across {excelByWeek.size} week{excelByWeek.size === 1 ? "" : "s"} imported.
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {monthlyForecastsData.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => clearForecastMutation.mutate()}
                  disabled={clearForecastMutation.isPending || typedWritesLocked}
                  title={typedWritesLocked ? "Select a single entity to edit typed forecasts" : undefined}
                  data-testid="button-clear-forecast"
                >
                  <Trash2 className="w-4 h-4 mr-1" />
                  Clear
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => setShowForecastImport(true)}
                disabled={typedWritesLocked}
                title={typedWritesLocked ? "Select a single entity to edit typed forecasts" : undefined}
                data-testid="button-open-forecast-import"
              >
                <Upload className="w-4 h-4 mr-1" />
                {monthlyForecastsData.length > 0 ? "Re-import" : "Import from Excel"}
              </Button>
            </div>
          </div>
        </Card>

        {/* Drilldown Dialog */}
        <Dialog open={drilldownPeriodIndex !== null} onOpenChange={(open) => { if (!open) { setDrilldownPeriodIndex(null); setDrilldownCategory(null); setDrilldownEditId(null); setDrilldownSortKey(null); setDrilldownSortDir("asc"); } }}>
          <DialogContent className="max-w-5xl max-h-[80vh] overflow-y-auto" data-testid="dialog-drilldown">
            {drilldownPeriodIndex !== null && breakdownData[drilldownPeriodIndex] && (() => {
              const period = breakdownData[drilldownPeriodIndex];
              const periodLabel = period.periodLabel;
              // Week-key range covered by this period, used to delete a typed
              // forecast line for just this period (weeks are Sunday-keyed).
              const periodRange = viewMode === "monthly"
                ? { from: format(startOfMonth(period.periodStart), "yyyy-MM-01"), to: format(startOfMonth(period.periodStart), "yyyy-MM-31") }
                : { from: format(period.periodStart, "yyyy-MM-dd"), to: format(period.periodStart, "yyyy-MM-dd") };
              const canDeleteForecastLabel = (label: string) => label !== "Expected AR Collections" && !typedWritesLocked;
              const renderForecastDeleteButton = (label: string) => canDeleteForecastLabel(label) ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteForecastTarget({ label, from: periodRange.from, to: periodRange.to, periodLabel })}
                  data-testid={`button-delete-forecast-${label}`}
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              ) : null;

              if (drilldownType === "ar") {
                const arBills = arAgingData.filter(ar => period.arIds.includes(ar.id));
                const sortedArBills = [...arBills].sort((a, b) => {
                  if (!drilldownSortKey) return 0;
                  const dir = drilldownSortDir === "asc" ? 1 : -1;
                  switch (drilldownSortKey) {
                    case "customer": return a.customerName.localeCompare(b.customerName) * dir;
                    case "invoice": return (a.invoiceNumber || "").localeCompare(b.invoiceNumber || "") * dir;
                    case "dueDate": return (new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()) * dir;
                    case "amount": return (Number(a.amount) - Number(b.amount)) * dir;
                    default: return 0;
                  }
                });
                // Typed/grid forecast inflows entered for this period, blended in
                // after the real invoices.
                const forecastRows = Object.entries(period.excelInByCategory)
                  .filter(([, amt]) => amt > 0)
                  .sort((a, b) => a[0].localeCompare(b[0]));
                const invoiceTotal = arBills.reduce((s, ar) => s + Number(ar.amount), 0);
                const forecastTotal = forecastRows.reduce((s, [, amt]) => s + amt, 0);
                return (
                  <>
                    <DialogHeader>
                      <DialogTitle data-testid="text-drilldown-title">AR Collections — {periodLabel}</DialogTitle>
                    </DialogHeader>
                    <div>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {renderSortHead("customer", "Customer")}
                            {renderSortHead("invoice", "Invoice #")}
                            {renderSortHead("dueDate", "Due Date")}
                            {renderSortHead("amount", "Amount", "right")}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {sortedArBills.map(ar => (
                            <TableRow key={ar.id} data-testid={`drilldown-ar-${ar.id}`}>
                              <TableCell className="font-medium">{ar.customerName}</TableCell>
                              <TableCell className="text-muted-foreground">{ar.invoiceNumber}</TableCell>
                              <TableCell className="font-mono text-muted-foreground">{format(new Date(ar.dueDate), "MM/dd/yyyy")}</TableCell>
                              <TableCell className="text-right font-mono">${Number(ar.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            </TableRow>
                          ))}
                          {forecastRows.map(([label, amt]) => (
                            <TableRow key={`forecast-in-${label}`} data-testid={`drilldown-ar-forecast-${label}`} className="bg-muted/20">
                              <TableCell className="font-medium">{label}</TableCell>
                              <TableCell>
                                <Badge variant="outline" className="text-[10px] font-normal">Forecast</Badge>
                              </TableCell>
                              <TableCell className="font-mono text-muted-foreground">—</TableCell>
                              <TableCell className="text-right font-mono">
                                <div className="flex items-center justify-end gap-1.5">
                                  <span>${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                                  {renderForecastDeleteButton(label)}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                      <div className="flex justify-end gap-6 mt-3 px-4 pb-2 text-sm font-semibold">
                        {forecastRows.length > 0 && (
                          <>
                            <div>Invoices: <span className="ml-1 font-mono">${invoiceTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span></div>
                            <div>Forecast: <span className="ml-1 font-mono">${forecastTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span></div>
                          </>
                        )}
                        <div>Total: <span className="ml-1 font-mono">${(invoiceTotal + forecastTotal).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span></div>
                      </div>
                    </div>
                  </>
                );
              }

              const apIds = drilldownCategory === "__all__"
                ? Object.values(period.apIdsByCategory).flat()
                : (period.apIdsByCategory[drilldownCategory || ""] || []);
              const apBills = apAgingData.filter(ap => apIds.includes(ap.id));
              const apAmountsById = period.apAmountsById || {};
              const hasPlan = (ap: typeof apBills[number]) => {
                const key = `${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`;
                const plan = installmentsByInvoice.get(key);
                return !!(plan && plan.length > 0);
              };
              const titleCat = drilldownCategory === "__all__" ? "All AP" : (drilldownCategory || "");
              // Typed/grid forecast outflows for this period, blended in after the
              // real bills — all categories for the "__all__" view, otherwise just
              // the selected category.
              const apForecastRows = (drilldownCategory === "__all__"
                ? Object.entries(period.excelOutByCategory)
                : Object.entries(period.excelOutByCategory).filter(([cat]) => cat === (drilldownCategory || "")))
                .filter(([, amt]) => amt > 0)
                .sort((a, b) => a[0].localeCompare(b[0]));
              const apForecastTotal = apForecastRows.reduce((s, [, amt]) => s + amt, 0);
              // Manual/recurring outflow items (Payroll, Rent, etc.) for this
              // period, shown alongside bills and typed forecast rows.
              const CC_CAT = "Credit Card Payments";
              const allManualEntries = (drilldownCategory === "__all__"
                ? Object.entries(period.manualByCategory)
                : Object.entries(period.manualByCategory).filter(([cat]) => cat === (drilldownCategory || "")))
                .filter(([, amt]) => amt > 0)
                .sort((a, b) => a[0].localeCompare(b[0]));
              const apManualTotal = allManualEntries.reduce((s, [, amt]) => s + amt, 0);
              // Credit card paydowns are aggregated into one category in the
              // table, but the drilldown breaks them back out per card.
              const showCcDetail = allManualEntries.some(([cat]) => cat === CC_CAT);
              const apManualRows = showCcDetail ? allManualEntries.filter(([cat]) => cat !== CC_CAT) : allManualEntries;
              const drilldownToday = new Date();
              drilldownToday.setHours(0, 0, 0, 0);
              const ccCardNameById = new Map(creditCardsData.map(c => [c.id, c.name]));
              const ccDetailRows = showCcDetail ? creditCardPaymentsData
                .map(p => {
                  const amount = Number(p.amount);
                  // Match the forecast: payments marked paid no longer appear.
                  if (p.paid) return null;
                  const eff = new Date(p.payDate);
                  if (eff < drilldownToday) eff.setTime(drilldownToday.getTime());
                  let ps: Date;
                  if (viewMode === "monthly") {
                    ps = startOfMonth(eff);
                  } else {
                    const d = new Date(eff);
                    ps = new Date(d.setDate(d.getDate() - d.getDay()));
                    ps.setHours(0, 0, 0, 0);
                  }
                  return { payment: p, amount, effDate: eff, periodKey: format(ps, "yyyy-MM-dd") };
                })
                .filter((r): r is { payment: typeof creditCardPaymentsData[number]; amount: number; effDate: Date; periodKey: string } => !!r && r.amount > 0 && r.periodKey === format(period.periodStart, "yyyy-MM-dd"))
                .sort((a, b) => a.effDate.getTime() - b.effDate.getTime()) : [];
              const sortedApBills = [...apBills].sort((a, b) => {
                if (!drilldownSortKey) return 0;
                const dir = drilldownSortDir === "asc" ? 1 : -1;
                switch (drilldownSortKey) {
                  case "vendor": return a.vendorName.localeCompare(b.vendorName) * dir;
                  case "invoice": return (a.invoiceNumber || "").localeCompare(b.invoiceNumber || "") * dir;
                  case "category": return (a.category || "").localeCompare(b.category || "") * dir;
                  case "dueDate": return (new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()) * dir;
                  case "amount": return (Number(a.amount) - Number(b.amount)) * dir;
                  case "periodAmount": return ((apAmountsById[a.id] || 0) - (apAmountsById[b.id] || 0)) * dir;
                  case "payDate": return (new Date(a.overridePayDate || a.dueDate).getTime() - new Date(b.overridePayDate || b.dueDate).getTime()) * dir;
                  default: return 0;
                }
              });

              return (
                <>
                  <DialogHeader>
                    <DialogTitle data-testid="text-drilldown-title">{titleCat} — {periodLabel}</DialogTitle>
                  </DialogHeader>
                  <div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {renderSortHead("vendor", "Vendor")}
                          {renderSortHead("invoice", "Invoice #")}
                          {drilldownCategory === "__all__" && renderSortHead("category", "Category")}
                          {renderSortHead("dueDate", "Due Date")}
                          {renderSortHead("amount", "Amount", "right")}
                          {renderSortHead("periodAmount", "Paid This Period", "right")}
                          {renderSortHead("payDate", "Scheduled Pay Date")}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sortedApBills.map(ap => (
                          <TableRow key={ap.id} data-testid={`drilldown-ap-${ap.id}`}>
                            <TableCell className="font-medium">
                              <div className="flex items-center gap-1.5">
                                <span>{ap.vendorName}</span>
                                {mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`) && (
                                  <Badge variant="outline" className="text-[10px] border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400" data-testid={`badge-drilldown-must-pay-${ap.id}`}>Must Pay</Badge>
                                )}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className={`h-5 w-5 ${mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`) ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}
                                  title="Toggle must-pay flag"
                                  onClick={() => toggleMustPay(ap.vendorName, ap.invoiceNumber)}
                                  data-testid={`button-drilldown-must-pay-${ap.id}`}
                                >
                                  <ShieldAlert className="w-3 h-3" />
                                </Button>
                              </div>
                            </TableCell>
                            <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                            {drilldownCategory === "__all__" && <TableCell className="text-sm">{ap.category || "—"}</TableCell>}
                            <TableCell className="font-mono text-muted-foreground">{format(new Date(ap.dueDate), "MM/dd/yyyy")}</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${Number(ap.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="text-right font-mono text-destructive" data-testid={`text-period-amount-${ap.id}`}>
                              <div className="flex items-center justify-end gap-1.5">
                                {hasPlan(ap) && (
                                  <Badge variant="outline" className="text-[10px] font-normal">plan</Badge>
                                )}
                                <span>${(apAmountsById[ap.id] || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              {drilldownEditId === ap.id ? (
                                <div className="flex items-center gap-1">
                                  <Input
                                    type="date"
                                    value={drilldownDateInput}
                                    onChange={(e) => setDrilldownDateInput(e.target.value)}
                                    className="h-8 w-40"
                                    data-testid={`input-drilldown-date-${ap.id}`}
                                  />
                                  <Button
                                    size="icon"
                                    className="h-8 w-8"
                                    onClick={() => {
                                      overrideDateMutation.mutate({
                                        id: ap.id,
                                        overridePayDate: drilldownDateInput || null,
                                      });
                                      setDrilldownEditId(null);
                                    }}
                                    data-testid={`button-drilldown-save-${ap.id}`}
                                  >
                                    <Check className="w-3 h-3" />
                                  </Button>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8"
                                    onClick={() => setDrilldownEditId(null)}
                                    data-testid={`button-drilldown-cancel-${ap.id}`}
                                  >
                                    <X className="w-3 h-3" />
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span className={`font-mono ${ap.overridePayDate ? "text-primary font-semibold" : "text-muted-foreground"}`}>
                                    {format(new Date(ap.overridePayDate || ap.dueDate), "MM/dd/yyyy")}
                                  </span>
                                  {ap.overridePayDate && <span className="text-xs text-primary">(manual)</span>}
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6"
                                    onClick={() => {
                                      setDrilldownEditId(ap.id);
                                      setDrilldownDateInput(format(new Date(ap.overridePayDate || ap.dueDate), "yyyy-MM-dd"));
                                    }}
                                    data-testid={`button-drilldown-edit-${ap.id}`}
                                  >
                                    <Edit2 className="w-3 h-3" />
                                  </Button>
                                </div>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                        {apForecastRows.map(([label, amt]) => (
                          <TableRow key={`forecast-out-${label}`} data-testid={`drilldown-ap-forecast-${label}`} className="bg-muted/20">
                            <TableCell className="font-medium">
                              <div className="flex items-center gap-1.5">
                                <span>{label}</span>
                                {mustPayLabelSet.has(normalizeVendorKey(label)) && (
                                  <Badge variant="outline" className="text-[10px] border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400" data-testid={`badge-must-pay-label-${label}`}>Must Pay</Badge>
                                )}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className={`h-5 w-5 ${mustPayLabelSet.has(normalizeVendorKey(label)) ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}
                                  title="Toggle must-pay flag for this forecast label"
                                  onClick={() => toggleMustPayLabel(label)}
                                  data-testid={`button-must-pay-label-${label}`}
                                >
                                  <ShieldAlert className="w-3 h-3" />
                                </Button>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="text-[10px] font-normal">Forecast</Badge>
                            </TableCell>
                            {drilldownCategory === "__all__" && <TableCell className="text-sm">{label}</TableCell>}
                            <TableCell className="font-mono text-muted-foreground">—</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="font-mono text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                <span>—</span>
                                {renderForecastDeleteButton(label)}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                        {apManualRows.map(([label, amt]) => (
                          <TableRow key={`manual-out-${label}`} data-testid={`drilldown-ap-manual-${label}`} className="bg-muted/20">
                            <TableCell className="font-medium">{label}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className="text-[10px] font-normal">Recurring</Badge>
                            </TableCell>
                            {drilldownCategory === "__all__" && <TableCell className="text-sm">{label}</TableCell>}
                            <TableCell className="font-mono text-muted-foreground">—</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="font-mono text-muted-foreground">—</TableCell>
                          </TableRow>
                        ))}
                        {ccDetailRows.map(({ payment, amount, effDate }) => (
                          <TableRow key={`cc-pay-${payment.id}`} data-testid={`drilldown-cc-payment-${payment.id}`} className="bg-muted/20">
                            <TableCell className="font-medium">{ccCardNameById.get(payment.creditCardId) || "Credit Card"}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5">
                                <Badge variant="outline" className="text-[10px] font-normal">Card Payment</Badge>
                                {payment.mustPay && (
                                  <Badge variant="outline" className="text-[10px] border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400" data-testid={`badge-cc-must-pay-${payment.id}`}>Must Pay</Badge>
                                )}
                              </div>
                            </TableCell>
                            {drilldownCategory === "__all__" && <TableCell className="text-sm">{CC_CAT}</TableCell>}
                            <TableCell className="font-mono text-muted-foreground">{format(effDate, "MM/dd/yyyy")}</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="text-right font-mono text-destructive">${amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                            <TableCell className="font-mono text-muted-foreground">{format(new Date(payment.payDate), "MM/dd/yyyy")}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    <div className="flex justify-end gap-6 mt-3 px-4 pb-2 text-sm font-semibold text-destructive">
                      <div>
                        Invoice Total: <span className="ml-1 font-mono">${apBills.reduce((s, ap) => s + Number(ap.amount), 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                      </div>
                      {apForecastTotal > 0 && (
                        <div>
                          Forecast: <span className="ml-1 font-mono">${apForecastTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                        </div>
                      )}
                      {apManualTotal > 0 && (
                        <div>
                          Recurring: <span className="ml-1 font-mono">${apManualTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                        </div>
                      )}
                      <div>
                        Paid This Period: <span className="ml-1 font-mono">${(Math.round((apBills.reduce((s, ap) => s + (apAmountsById[ap.id] || 0), 0) + apForecastTotal + apManualTotal) * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                      </div>
                    </div>
                  </div>
                </>
              );
            })()}
          </DialogContent>
        </Dialog>

        {/* Delete-forecast-line confirmation */}
        <Dialog open={deleteForecastTarget !== null} onOpenChange={(open) => { if (!open) setDeleteForecastTarget(null); }}>
          <DialogContent className="max-w-md" data-testid="dialog-delete-forecast">
            {deleteForecastTarget && (
              <>
                <DialogHeader>
                  <DialogTitle>Delete "{deleteForecastTarget.label}" forecast?</DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">
                  You can remove this forecast line just from {deleteForecastTarget.periodLabel}, or remove it from the entire forecast (all periods). This can't be undone.
                </p>
                <div className="flex flex-col gap-2 mt-2">
                  <Button
                    variant="destructive"
                    disabled={deleteForecastLabelMutation.isPending}
                    onClick={() => deleteForecastLabelMutation.mutate({ label: deleteForecastTarget.label, from: deleteForecastTarget.from, to: deleteForecastTarget.to })}
                    data-testid="button-delete-forecast-period"
                  >
                    Delete for {deleteForecastTarget.periodLabel} only
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={deleteForecastLabelMutation.isPending}
                    onClick={() => deleteForecastLabelMutation.mutate({ label: deleteForecastTarget.label })}
                    data-testid="button-delete-forecast-all"
                  >
                    Delete from all periods
                  </Button>
                  <Button variant="outline" onClick={() => setDeleteForecastTarget(null)} data-testid="button-delete-forecast-cancel">
                    Cancel
                  </Button>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Credit Cards Section */}
        <Card className={sectionCardCls("cards")}>
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-semibold"><CardChevron id="cards" />Credit Cards</h3>
              <p className="text-sm text-muted-foreground">
                Manage card limits and move AP bills onto a card. A bill charged to a card leaves the cash forecast and draws down that card's available credit.
              </p>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground">Total available credit</p>
              <p
                className={`text-2xl font-bold ${creditCardSummary.totalAvailable < 0 ? "text-destructive" : "text-green-600"}`}
                data-testid="text-total-available-credit"
              >
                ${creditCardSummary.totalAvailable.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </p>
              <p className="text-xs text-muted-foreground">
                of ${creditCardSummary.totalLimit.toLocaleString(undefined, { minimumFractionDigits: 2 })} limit
              </p>
            </div>
          </div>

          {creditCardsData.length > 0 && (
            <div className="overflow-x-auto mb-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Card</TableHead>
                    <TableHead className="text-right">Credit Limit</TableHead>
                    <TableHead className="text-right">Current Balance</TableHead>
                    <TableHead className="text-right">Charged Bills</TableHead>
                    <TableHead className="text-right">Scheduled Paydowns</TableHead>
                    <TableHead className="text-right">Available</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {creditCardSummary.byCard.map(({ card, chargedCount, chargedTotal, scheduledPayments, available }) => (
                    <TableRow key={card.id} data-testid={`card-row-${card.id}`}>
                      {editingCardId === card.id ? (
                        <>
                          <TableCell>
                            <Input
                              value={editCardName}
                              onChange={(e) => setEditCardName(e.target.value)}
                              className="h-8"
                              data-testid={`input-edit-card-name-${card.id}`}
                            />
                            {entitiesData.length > 1 && (
                              <Select value={editCardEntityId || String(defaultEntityId)} onValueChange={(v) => setEditCardEntityId(v)}>
                                <SelectTrigger className="h-8 mt-1" data-testid={`select-edit-card-entity-${card.id}`}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {activeEntities.map((e) => (
                                    <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <Input
                              type="number"
                              value={editCardLimit}
                              onChange={(e) => setEditCardLimit(e.target.value)}
                              className="h-8 text-right"
                              data-testid={`input-edit-card-limit-${card.id}`}
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            <Input
                              type="number"
                              value={editCardBalance}
                              onChange={(e) => setEditCardBalance(e.target.value)}
                              className="h-8 text-right"
                              data-testid={`input-edit-card-balance-${card.id}`}
                            />
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground" data-testid={`text-card-charged-${card.id}`}>
                            {chargedCount} (${chargedTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })})
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground">—</TableCell>
                          <TableCell className="text-right text-muted-foreground">—</TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                size="icon"
                                className="h-7 w-7"
                                onClick={() =>
                                  updateCardMutation.mutate({
                                    id: card.id,
                                    name: editCardName.trim(),
                                    creditLimit: editCardLimit || "0",
                                    currentBalance: editCardBalance || "0",
                                    entityId: editCardEntityId ? parseInt(editCardEntityId) : null,
                                  })
                                }
                                disabled={!editCardName.trim() || updateCardMutation.isPending}
                                data-testid={`button-save-card-${card.id}`}
                              >
                                <Check className="w-3 h-3" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => setEditingCardId(null)}
                                data-testid={`button-cancel-card-${card.id}`}
                              >
                                <X className="w-3 h-3" />
                              </Button>
                            </div>
                          </TableCell>
                        </>
                      ) : (
                        <>
                          <TableCell className="font-medium" data-testid={`text-card-name-${card.id}`}>{card.name}</TableCell>
                          <TableCell className="text-right font-mono" data-testid={`text-card-limit-${card.id}`}>
                            ${Number(card.creditLimit).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right font-mono" data-testid={`text-card-balance-${card.id}`}>
                            ${Number(card.currentBalance).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right font-mono" data-testid={`text-card-charged-${card.id}`}>
                            {chargedCount} (${chargedTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })})
                          </TableCell>
                          <TableCell className="text-right font-mono text-green-600" data-testid={`text-card-scheduled-paydowns-${card.id}`}>
                            {scheduledPayments > 0 ? `-$${scheduledPayments.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : "—"}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold ${available < 0 ? "text-destructive" : "text-green-600"}`}
                            data-testid={`text-card-available-${card.id}`}
                          >
                            ${available.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => {
                                  setTimelineCardId(card.id);
                                  setNewPaymentDate("");
                                  setNewPaymentAmount("");
                                  setNewPaymentNote("");
                                }}
                                data-testid={`button-schedule-card-${card.id}`}
                                title="Payment schedule & limit timeline"
                              >
                                <CalendarClock className="w-3 h-3" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => {
                                  setEditingCardId(card.id);
                                  setEditCardName(card.name);
                                  setEditCardLimit(String(card.creditLimit));
                                  setEditCardBalance(String(card.currentBalance));
                                  setEditCardEntityId(card.entityId ? String(card.entityId) : "");
                                }}
                                data-testid={`button-edit-card-${card.id}`}
                              >
                                <Edit2 className="w-3 h-3" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-destructive"
                                onClick={() => deleteCardMutation.mutate(card.id)}
                                disabled={deleteCardMutation.isPending}
                                data-testid={`button-delete-card-${card.id}`}
                              >
                                <Trash2 className="w-3 h-3" />
                              </Button>
                            </div>
                          </TableCell>
                        </>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[140px]">
              <Label htmlFor="new-card-name" className="text-xs text-muted-foreground">Card name</Label>
              <Input
                id="new-card-name"
                value={newCardName}
                onChange={(e) => setNewCardName(e.target.value)}
                placeholder="e.g. Amex Business"
                className="h-9"
                data-testid="input-new-card-name"
              />
            </div>
            <div className="w-32">
              <Label htmlFor="new-card-limit" className="text-xs text-muted-foreground">Credit limit</Label>
              <Input
                id="new-card-limit"
                type="number"
                value={newCardLimit}
                onChange={(e) => setNewCardLimit(e.target.value)}
                placeholder="0.00"
                className="h-9 text-right"
                data-testid="input-new-card-limit"
              />
            </div>
            <div className="w-32">
              <Label htmlFor="new-card-balance" className="text-xs text-muted-foreground">Current balance</Label>
              <Input
                id="new-card-balance"
                type="number"
                value={newCardBalance}
                onChange={(e) => setNewCardBalance(e.target.value)}
                placeholder="0.00"
                className="h-9 text-right"
                data-testid="input-new-card-balance"
              />
            </div>
            <Button
              onClick={() =>
                createCardMutation.mutate({
                  name: newCardName.trim(),
                  creditLimit: newCardLimit || "0",
                  currentBalance: newCardBalance || "0",
                })
              }
              disabled={!newCardName.trim() || createCardMutation.isPending}
              data-testid="button-add-card"
            >
              <Plus className="w-4 h-4 mr-1" />Add card
            </Button>
          </div>
        </Card>

        {/* Credit Card payment schedule + limit timeline dialog */}
        <Dialog open={timelineCardId !== null} onOpenChange={(open) => { if (!open) setTimelineCardId(null); }}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="dialog-card-timeline">
            <DialogHeader>
              <DialogTitle>
                {timelineCard ? `${timelineCard.name} — Payment Schedule & Limit Timeline` : "Payment Schedule"}
              </DialogTitle>
            </DialogHeader>

            {timelineCard && (
              <div className="space-y-6">
                <p className="text-sm text-muted-foreground">
                  Schedule when you'll pay this card down. Each payment lowers the balance in its month, freeing up available credit. Bills charged to this card add to the balance on their pay date.
                </p>

                {/* Add a scheduled payment */}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-40">
                    <Label htmlFor="new-payment-date" className="text-xs text-muted-foreground">Payment date</Label>
                    <Input
                      id="new-payment-date"
                      type="date"
                      value={newPaymentDate}
                      onChange={(e) => setNewPaymentDate(e.target.value)}
                      className="h-9"
                      data-testid="input-payment-date"
                    />
                  </div>
                  <div className="w-32">
                    <Label htmlFor="new-payment-amount" className="text-xs text-muted-foreground">Amount</Label>
                    <Input
                      id="new-payment-amount"
                      type="number"
                      value={newPaymentAmount}
                      onChange={(e) => setNewPaymentAmount(e.target.value)}
                      placeholder="0.00"
                      className="h-9 text-right"
                      data-testid="input-payment-amount"
                    />
                  </div>
                  <div className="flex-1 min-w-[120px]">
                    <Label htmlFor="new-payment-note" className="text-xs text-muted-foreground">Note (optional)</Label>
                    <Input
                      id="new-payment-note"
                      value={newPaymentNote}
                      onChange={(e) => setNewPaymentNote(e.target.value)}
                      placeholder="e.g. Statement payment"
                      className="h-9"
                      data-testid="input-payment-note"
                    />
                  </div>
                  <div className="flex items-center gap-2 pb-2">
                    <Checkbox
                      id="new-payment-must-pay"
                      checked={newPaymentMustPay}
                      onCheckedChange={(checked) => setNewPaymentMustPay(checked === true)}
                      data-testid="checkbox-payment-must-pay"
                    />
                    <Label htmlFor="new-payment-must-pay" className="flex items-center gap-1 cursor-pointer text-xs text-muted-foreground">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      Must pay
                    </Label>
                  </div>
                  <Button
                    onClick={() =>
                      createCardPaymentMutation.mutate({
                        creditCardId: timelineCard.id,
                        payDate: newPaymentDate,
                        amount: newPaymentAmount || "0",
                        note: newPaymentNote.trim() || undefined,
                        mustPay: newPaymentMustPay,
                      })
                    }
                    disabled={!newPaymentDate || !newPaymentAmount || createCardPaymentMutation.isPending}
                    data-testid="button-add-payment"
                  >
                    <Plus className="w-4 h-4 mr-1" />Add payment
                  </Button>
                </div>

                {/* Scheduled payments list */}
                <div>
                  <h4 className="text-sm font-semibold mb-2">Scheduled payments</h4>
                  {(paymentsByCard.get(timelineCard.id) || []).length === 0 ? (
                    <p className="text-sm text-muted-foreground" data-testid="text-no-payments">No payments scheduled yet.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                          <TableHead>Note</TableHead>
                          <TableHead></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {[...(paymentsByCard.get(timelineCard.id) || [])]
                          .sort((a, b) => new Date(a.payDate).getTime() - new Date(b.payDate).getTime())
                          .map((p) => (
                            <TableRow key={p.id} data-testid={`payment-row-${p.id}`}>
                              <TableCell className="font-mono" data-testid={`text-payment-date-${p.id}`}>
                                {format(new Date(p.payDate), "MM/dd/yyyy")}
                              </TableCell>
                              <TableCell className="text-right font-mono" data-testid={`text-payment-amount-${p.id}`}>
                                ${Number(p.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </TableCell>
                              <TableCell className="text-muted-foreground">
                                <div className="flex items-center gap-1.5">
                                  <span>{p.note || "—"}</span>
                                  {p.paid && (
                                    <Badge variant="outline" className="text-[10px] border-green-600 text-green-600 dark:border-green-400 dark:text-green-400" data-testid={`badge-payment-paid-${p.id}`}>Paid</Badge>
                                  )}
                                  {p.mustPay && (
                                    <Badge variant="outline" className="text-[10px] border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400" data-testid={`badge-payment-must-pay-${p.id}`}>Must Pay</Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => markCardPaymentPaidMutation.mutate({ id: p.id, paid: !p.paid })}
                                  disabled={markCardPaymentPaidMutation.isPending}
                                  data-testid={`button-toggle-paid-${p.id}`}
                                >
                                  {p.paid ? "Mark unpaid" : "Mark paid"}
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 text-destructive"
                                  onClick={() => deleteCardPaymentMutation.mutate(p.id)}
                                  disabled={deleteCardPaymentMutation.isPending}
                                  data-testid={`button-delete-payment-${p.id}`}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  )}
                </div>

                {/* Month-by-month limit timeline */}
                <div>
                  <h4 className="text-sm font-semibold mb-2">Limit timeline</h4>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Month</TableHead>
                          <TableHead className="text-right">Beginning</TableHead>
                          <TableHead className="text-right">Charges</TableHead>
                          <TableHead className="text-right">Payments</TableHead>
                          <TableHead className="text-right">Ending Balance</TableHead>
                          <TableHead className="text-right">Available Limit</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {timelineData.map((row) => (
                          <TableRow key={row.key} data-testid={`timeline-row-${row.key}`}>
                            <TableCell className="font-medium" data-testid={`text-timeline-month-${row.key}`}>{row.label}</TableCell>
                            <TableCell className="text-right font-mono text-muted-foreground">
                              ${row.beginning.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                            <TableCell className="text-right font-mono">
                              {row.charges > 0 ? `+$${row.charges.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-green-600">
                              {row.payments > 0 ? `-$${row.payments.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono font-semibold" data-testid={`text-timeline-ending-${row.key}`}>
                              ${row.ending.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                            <TableCell
                              className={`text-right font-mono font-semibold ${row.available < 0 ? "text-destructive" : "text-green-600"}`}
                              data-testid={`text-timeline-available-${row.key}`}
                            >
                              ${row.available.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* AP Aging Section */}
        <Card className={sectionCardCls("new-bills")} data-testid="card-new-bills">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-semibold flex items-center gap-2">
                <CardChevron id="new-bills" />New Bills Since Last Review
                {newBills.length > 0 && (
                  <Badge variant="destructive" data-testid="badge-new-bills-count">{newBills.length}</Badge>
                )}
              </h3>
              <p className="text-sm text-muted-foreground">
                Bills that appeared in a Ramp sync or CSV import since you last marked bills reviewed. Check them against your typed forecast plugs below so nothing is double counted.
                {billReviewData?.lastReviewedAt && (
                  <> Last reviewed {new Date(billReviewData.lastReviewedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.</>
                )}
              </p>
            </div>
            {newBills.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => markReviewedMutation.mutate()}
                disabled={markReviewedMutation.isPending}
                data-testid="button-mark-reviewed"
              >
                {markReviewedMutation.isPending ? "Saving..." : "Mark all reviewed"}
              </Button>
            )}
          </div>
          {newBills.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-no-new-bills">
              No new bills since your last review.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:text-foreground"
                        onClick={() => setNewBillsSortVendor((s) => (s === "asc" ? "desc" : s === "desc" ? null : "asc"))}
                        title="Sort by vendor (click to toggle A–Z, Z–A, newest first)"
                        data-testid="button-sort-new-bills-vendor"
                      >
                        Vendor
                        {newBillsSortVendor === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : newBillsSortVendor === "desc" ? <ArrowDown className="w-3.5 h-3.5" /> : <ArrowUpDown className="w-3.5 h-3.5 opacity-50" />}
                      </button>
                    </TableHead>
                    <TableHead>Invoice #</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Due Date</TableHead>
                    <TableHead>First Seen</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {newBills.map(({ ap, firstSeen }) => (
                    <TableRow key={ap.id} data-testid={`row-new-bill-${ap.id}`}>
                      <TableCell className="font-medium">{ap.vendorName}</TableCell>
                      <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                      <TableCell className="text-muted-foreground">{ap.category || "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{new Date(ap.dueDate).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</TableCell>
                      <TableCell className="text-muted-foreground">{firstSeen ? firstSeen.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums font-medium">${Number(ap.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        <Card className={sectionCardCls("ap-aging")}>
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-semibold"><CardChevron id="ap-aging" />Accounts Payable Aging</h3>
              <p className="text-sm text-muted-foreground">Import AP aging to schedule upcoming payments</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={apFileRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleApFileChange}
                data-testid="input-ap-file"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => syncRampApMutation.mutate()}
                disabled={syncRampApMutation.isPending}
                data-testid="button-sync-ramp"
                title="Replace AP aging with the latest open bills from Ramp"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${syncRampApMutation.isPending ? "animate-spin" : ""}`} />
                {syncRampApMutation.isPending ? "Syncing..." : "Sync from Ramp"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => apFileRef.current?.click()}
                disabled={importApMutation.isPending}
                data-testid="button-import-ap"
              >
                <Upload className="w-4 h-4 mr-2" />
                {importApMutation.isPending ? "Importing..." : "Import CSV"}
              </Button>
              {apAgingData.length > 0 && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => clearApMutation.mutate()}
                  disabled={clearApMutation.isPending}
                  data-testid="button-clear-ap"
                >
                  <Trash2 className="w-4 h-4 mr-2" />
                  Clear All
                </Button>
              )}
            </div>
          </div>

          {apAgingData.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <FileSpreadsheet className="w-10 h-10 mx-auto mb-2 opacity-50" />
              <p>No AP aging data. Import a CSV to get started.</p>
              <p className="text-xs mt-1">Expected columns: Vendor Name, Invoice Number, Invoice Date, Due Date, Amount, Category (optional)</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <div className="relative flex-1 min-w-[200px] max-w-[300px]">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search vendors..."
                    value={apFilterVendor}
                    onChange={(e) => setApFilterVendor(e.target.value)}
                    className="pl-9 h-9"
                    data-testid="input-filter-vendor"
                  />
                </div>
                <Select value={apFilterCategory || "__all__"} onValueChange={(val) => setApFilterCategory(val === "__all__" ? "" : val)}>
                  <SelectTrigger className="w-[200px] h-9" data-testid="select-filter-category">
                    <Filter className="w-4 h-4 mr-2 text-muted-foreground" />
                    <SelectValue placeholder="All Categories" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All Categories</SelectItem>
                    <SelectItem value="__none__">Uncategorized</SelectItem>
                    {apCategories.map(cat => (
                      <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-sm text-muted-foreground" data-testid="text-filter-count">
                  {filteredApData.length} of {apAgingData.length} bills
                </span>
                {selectedApIds.size > 0 && (
                  <div className="flex items-center gap-2 ml-auto">
                    <span className="text-sm font-medium" data-testid="text-selected-count">{selectedApIds.size} selected</span>
                    {showBulkDatePicker ? (
                      <div className="flex items-center gap-1">
                        <Input
                          type="date"
                          value={bulkDateInput}
                          onChange={(e) => setBulkDateInput(e.target.value)}
                          className="h-9 w-40"
                          data-testid="input-bulk-date"
                        />
                        <Button
                          size="sm"
                          onClick={() => bulkOverrideMutation.mutate({ ids: Array.from(selectedApIds), overridePayDate: bulkDateInput || null })}
                          disabled={!bulkDateInput || bulkOverrideMutation.isPending}
                          data-testid="button-apply-bulk-date"
                        >
                          <Check className="w-3 h-3 mr-1" />
                          Apply
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => { setShowBulkDatePicker(false); setBulkDateInput(""); }}
                          data-testid="button-cancel-bulk-date"
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : showBulkCategoryPicker ? (
                      <div className="flex items-center gap-1">
                        <CategorySelect
                          value={bulkCategoryInput || null}
                          onChange={(v) => setBulkCategoryInput(v ?? "")}
                          options={categoryOptions}
                          placeholder="Category"
                          className="h-9 w-40"
                          testid="select-bulk-category"
                        />
                        <Button
                          size="sm"
                          onClick={() => bulkCategoryMutation.mutate({ ids: Array.from(selectedApIds), category: bulkCategoryInput.trim() || null })}
                          disabled={bulkCategoryMutation.isPending}
                          data-testid="button-apply-bulk-category"
                        >
                          <Check className="w-3 h-3 mr-1" />
                          Apply
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => { setShowBulkCategoryPicker(false); setBulkCategoryInput(""); }}
                          data-testid="button-cancel-bulk-category"
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : showBulkCardPicker ? (
                      <div className="flex items-center gap-1">
                        <Select
                          value={bulkCardInput || undefined}
                          onValueChange={(v) => setBulkCardInput(v)}
                        >
                          <SelectTrigger className="h-9 w-44" data-testid="select-bulk-card">
                            <SelectValue placeholder="Choose card" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Pay with cash</SelectItem>
                            {creditCardsData.map((card) => (
                              <SelectItem key={card.id} value={String(card.id)}>
                                {card.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          onClick={() => bulkAssignCardMutation.mutate({ ids: Array.from(selectedApIds), creditCardId: bulkCardInput === "none" ? null : Number(bulkCardInput) })}
                          disabled={!bulkCardInput || bulkAssignCardMutation.isPending}
                          data-testid="button-apply-bulk-card"
                        >
                          <Check className="w-3 h-3 mr-1" />
                          Apply
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => { setShowBulkCardPicker(false); setBulkCardInput(""); }}
                          data-testid="button-cancel-bulk-card"
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowBulkDatePicker(true)}
                          data-testid="button-set-pay-date"
                        >
                          <CalendarDays className="w-4 h-4 mr-1" />
                          Set Pay Date
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => bulkPushMutation.mutate({ ids: Array.from(selectedApIds), days: 7 })}
                          disabled={bulkPushMutation.isPending}
                          data-testid="button-push-1-week"
                        >
                          <CalendarDays className="w-4 h-4 mr-1" />
                          Push +1 Week
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => bulkPushMutation.mutate({ ids: Array.from(selectedApIds), days: 28 })}
                          disabled={bulkPushMutation.isPending}
                          data-testid="button-push-4-weeks"
                        >
                          <CalendarDays className="w-4 h-4 mr-1" />
                          Push +4 Weeks
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowBulkCategoryPicker(true)}
                          data-testid="button-set-category"
                        >
                          Set Category
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => requestMoveToMuseum(Array.from(selectedApIds))}
                          disabled={moveToMuseumMutation.isPending}
                          data-testid="button-bulk-move-museum"
                        >
                          <Landmark className="w-4 h-4 mr-1" />
                          Move to Motion Museum
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const selected = apAgingData.filter(ap => selectedApIds.has(ap.id));
                            const allFlagged = selected.length > 0 && selected.every(ap => mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`));
                            selected.forEach(ap => {
                              const flagged = mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);
                              if (allFlagged && flagged) unmarkMustPayMutation.mutate({ vendorName: ap.vendorName, invoiceNumber: ap.invoiceNumber });
                              else if (!allFlagged && !flagged) markMustPayMutation.mutate({ vendorName: ap.vendorName, invoiceNumber: ap.invoiceNumber });
                            });
                          }}
                          disabled={markMustPayMutation.isPending || unmarkMustPayMutation.isPending}
                          data-testid="button-bulk-must-pay"
                        >
                          <ShieldAlert className="w-4 h-4 mr-1" />
                          {(() => {
                            const selected = apAgingData.filter(ap => selectedApIds.has(ap.id));
                            const allFlagged = selected.length > 0 && selected.every(ap => mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`));
                            return allFlagged ? "Clear Must-Pay" : "Mark Must-Pay";
                          })()}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowBulkCardPicker(true)}
                          disabled={creditCardsData.length === 0}
                          data-testid="button-set-credit-card"
                        >
                          <CreditCardIcon className="w-4 h-4 mr-1" />
                          Pay by Credit Card
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedApIds(new Set())}
                          data-testid="button-clear-selection"
                        >
                          Clear
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <ScrollArea className="h-[400px]">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[40px]">
                      <Checkbox
                        checked={filteredApData.length > 0 && filteredApData.every(ap => selectedApIds.has(ap.id))}
                        onCheckedChange={(checked) => {
                          if (checked) {
                            setSelectedApIds(new Set([...selectedApIds, ...filteredApData.map(ap => ap.id)]));
                          } else {
                            const filtered = new Set(filteredApData.map(ap => ap.id));
                            setSelectedApIds(new Set([...selectedApIds].filter(id => !filtered.has(id))));
                          }
                        }}
                        data-testid="checkbox-select-all"
                      />
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("vendorName")} data-testid="sort-vendor">
                      <div className="flex items-center">Vendor<SortIcon field="vendorName" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("invoiceNumber")} data-testid="sort-invoice">
                      <div className="flex items-center">Invoice #<SortIcon field="invoiceNumber" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("category")} data-testid="sort-category">
                      <div className="flex items-center">Category<SortIcon field="category" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("invoiceDate")} data-testid="sort-invoice-date">
                      <div className="flex items-center">Invoice Date<SortIcon field="invoiceDate" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("dueDate")} data-testid="sort-due-date">
                      <div className="flex items-center">Due Date<SortIcon field="dueDate" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none text-right" onClick={() => handleApSort("amount")} data-testid="sort-amount">
                      <div className="flex items-center justify-end">Amount<SortIcon field="amount" /></div>
                    </TableHead>
                    <TableHead className="cursor-pointer select-none" onClick={() => handleApSort("overridePayDate")} data-testid="sort-pay-date">
                      <div className="flex items-center">Scheduled Pay Date<SortIcon field="overridePayDate" /></div>
                    </TableHead>
                    <TableHead>Pay with card</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedApData.map((ap) => {
                    const isPaid = paidSet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);
                    const isMustPay = mustPaySet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);
                    const partialPaid = partialPaidFor(ap.vendorName, ap.invoiceNumber);
                    const remaining = remainingFor(ap);
                    return (
                    <TableRow key={ap.id} data-testid={`ap-row-${ap.id}`} className={`${selectedApIds.has(ap.id) ? "bg-accent/50" : ""} ${isPaid ? "opacity-60" : ""}`}>
                      <TableCell>
                        <Checkbox
                          checked={selectedApIds.has(ap.id)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selectedApIds);
                            if (checked) next.add(ap.id); else next.delete(ap.id);
                            setSelectedApIds(next);
                          }}
                          data-testid={`checkbox-ap-${ap.id}`}
                        />
                      </TableCell>
                      <TableCell className="font-medium">
                        <div className="flex items-center gap-2">
                          <span>{ap.vendorName}</span>
                          {isPaid && (
                            <Badge variant="outline" className="text-[10px] border-green-600 text-green-600 dark:border-green-400 dark:text-green-400" data-testid={`badge-paid-${ap.id}`}>Paid</Badge>
                          )}
                          {isMustPay && (
                            <Badge variant="outline" className="text-[10px] border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400" data-testid={`badge-must-pay-${ap.id}`}>Must Pay</Badge>
                          )}
                          {!isPaid && partialPaid > 0 && (
                            <Badge variant="outline" className="text-[10px] border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400" data-testid={`badge-partial-${ap.id}`}>
                              Partly Paid ${partialPaid.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                      <TableCell>
                        {editingCategoryApId === ap.id ? (
                          <div className="flex items-center gap-1">
                            <CategorySelect
                              value={categoryInput || null}
                              onChange={(v) => {
                                setCategoryInput(v ?? "");
                                categoryMutation.mutate({ id: ap.id, category: v });
                              }}
                              options={categoryOptions}
                              allowClear
                              placeholder="Category"
                              className="h-8 w-40"
                              testid={`select-category-${ap.id}`}
                            />
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8"
                              onClick={() => setEditingCategoryApId(null)}
                              data-testid={`button-cancel-category-${ap.id}`}
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <span className={ap.category ? "text-foreground" : "text-muted-foreground text-xs italic"}>
                              {ap.category || "—"}
                            </span>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              onClick={() => {
                                setEditingCategoryApId(ap.id);
                                setCategoryInput(ap.category || "");
                              }}
                              data-testid={`button-edit-category-${ap.id}`}
                            >
                              <Edit2 className="w-3 h-3" />
                            </Button>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(ap.invoiceDate), "MM/dd/yyyy")}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(ap.dueDate), "MM/dd/yyyy")}
                      </TableCell>
                      <TableCell className="text-right font-mono text-destructive">
                        {!isPaid && partialPaid > 0 ? (
                          <div className="flex flex-col items-end">
                            <span className="text-xs text-muted-foreground line-through">
                              ${Number(ap.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                            <span data-testid={`text-remaining-${ap.id}`}>
                              ${remaining.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          </div>
                        ) : (
                          <>${Number(ap.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</>
                        )}
                      </TableCell>
                      <TableCell>
                        {editingApId === ap.id ? (
                          <div className="flex items-center gap-1">
                            <Input
                              type="date"
                              value={overrideDateInput}
                              onChange={(e) => setOverrideDateInput(e.target.value)}
                              className="h-8 w-40"
                              data-testid={`input-override-date-${ap.id}`}
                            />
                            <Button
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => {
                                overrideDateMutation.mutate({
                                  id: ap.id,
                                  overridePayDate: overrideDateInput || null,
                                });
                              }}
                              data-testid={`button-save-override-${ap.id}`}
                            >
                              <Check className="w-3 h-3" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8"
                              onClick={() => {
                                if (ap.overridePayDate) {
                                  overrideDateMutation.mutate({ id: ap.id, overridePayDate: null });
                                }
                                setEditingApId(null);
                              }}
                              data-testid={`button-cancel-override-${ap.id}`}
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </div>
                        ) : (() => {
                          const apPlan = installmentsByInvoice.get(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`);
                          const hasPlan = !!apPlan && apPlan.length > 0;
                          return (
                          <div className="flex items-center gap-2">
                            {hasPlan ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" data-testid={`badge-plan-${ap.id}`}>
                                <CalendarClock className="w-3 h-3" />
                                {apPlan!.length}-payment plan
                              </span>
                            ) : (
                              <>
                                <span className={`font-mono ${ap.overridePayDate ? "text-primary font-semibold" : "text-muted-foreground"}`}>
                                  {format(new Date(ap.overridePayDate || ap.dueDate), "MM/dd/yyyy")}
                                </span>
                                {ap.overridePayDate && (
                                  <span className="text-xs text-primary">(manual)</span>
                                )}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  onClick={() => {
                                    setEditingApId(ap.id);
                                    setOverrideDateInput(
                                      format(new Date(ap.overridePayDate || ap.dueDate), "yyyy-MM-dd")
                                    );
                                  }}
                                  data-testid={`button-edit-pay-date-${ap.id}`}
                                >
                                  <Edit2 className="w-3 h-3" />
                                </Button>
                              </>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              title="Split into a payment plan"
                              onClick={() => openPlanDialog(ap)}
                              data-testid={`button-payment-plan-${ap.id}`}
                            >
                              <CalendarClock className="w-3 h-3" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className={`h-6 w-6 ${isPaid ? "text-green-600 dark:text-green-400" : ""}`}
                              title={isPaid ? "Unmark as paid" : "Mark as paid (removes from forecast)"}
                              onClick={() => togglePaid(ap.vendorName, ap.invoiceNumber)}
                              data-testid={`button-toggle-paid-${ap.id}`}
                            >
                              {isPaid ? <Undo2 className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                            </Button>
                            {!isPaid && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className={`h-6 w-6 ${partialPaid > 0 ? "text-blue-600 dark:text-blue-400" : ""}`}
                                title={partialPaid > 0 ? "Partial payment applied — manage" : "Apply a partial payment"}
                                onClick={() => {
                                  setPartialDialogBill(ap);
                                  setPartialAmountInput("");
                                }}
                                data-testid={`button-partial-payment-${ap.id}`}
                              >
                                <HandCoins className="w-3 h-3" />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className={`h-6 w-6 ${isMustPay ? "text-amber-600 dark:text-amber-400" : ""}`}
                              title={isMustPay ? "Remove must-pay flag" : "Flag as must-pay (counts toward the must-pay ending balance)"}
                              onClick={() => toggleMustPay(ap.vendorName, ap.invoiceNumber)}
                              data-testid={`button-toggle-must-pay-${ap.id}`}
                            >
                              <ShieldAlert className="w-3 h-3" />
                            </Button>
                            {!isMotionMuseumCategory(ap.category) && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                title="Move to Motion Museum (removes from main AP and forecast)"
                                onClick={() => requestMoveToMuseum([ap.id])}
                                disabled={moveToMuseumMutation.isPending}
                                data-testid={`button-move-museum-${ap.id}`}
                              >
                                <Landmark className="w-3 h-3" />
                              </Button>
                            )}
                          </div>
                          );
                        })()}
                      </TableCell>
                      <TableCell>
                        <Select
                          value={ap.creditCardId ? String(ap.creditCardId) : "none"}
                          onValueChange={(val) =>
                            assignApCardMutation.mutate({
                              id: ap.id,
                              creditCardId: val === "none" ? null : Number(val),
                            })
                          }
                        >
                          <SelectTrigger className="h-8 w-[140px]" data-testid={`select-ap-card-${ap.id}`}>
                            <SelectValue placeholder="Cash" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Pay with cash</SelectItem>
                            {creditCardsData.map((card) => (
                              <SelectItem key={card.id} value={String(card.id)}>
                                {card.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </ScrollArea>
            </>
          )}
          {apAgingData.length > 0 && (
            <div className="mt-3 flex justify-end gap-4 text-sm text-muted-foreground">
              {(apFilterVendor || apFilterCategory) && (
                <span>Filtered: <span className="font-semibold text-destructive" data-testid="text-ap-filtered-total">
                  ${filteredApData.filter(ap => !paidSet.has(`${normalizeVendorKey(ap.vendorName)}||${ap.invoiceNumber.trim()}`)).reduce((sum, ap) => sum + remainingFor(ap), 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </span></span>
              )}
              <span>Total: <span className="font-semibold text-destructive" data-testid="text-ap-total">
                ${summaryMetrics.totalAP.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span></span>
            </div>
          )}
        </Card>

        {/* Partial payment dialog */}
        <Dialog open={partialDialogBill !== null} onOpenChange={(open) => { if (!open) { setPartialDialogBill(null); setPartialAmountInput(""); } }}>
          <DialogContent data-testid="dialog-partial-payment">
            <DialogHeader>
              <DialogTitle>Apply a partial payment</DialogTitle>
            </DialogHeader>
            {partialDialogBill && (() => {
              const bill = partialDialogBill;
              const paidSoFar = partialPaidFor(bill.vendorName, bill.invoiceNumber);
              const remaining = remainingFor(bill);
              const entered = Number(partialAmountInput);
              const enteredValid = Number.isFinite(entered) && entered > 0;
              const coversFull = enteredValid && entered >= remaining - 0.005;
              return (
                <div className="space-y-4">
                  <div className="text-sm space-y-1">
                    <p className="font-medium">{bill.vendorName} — Invoice {bill.invoiceNumber}</p>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Bill total</span>
                      <span className="font-mono">${Number(bill.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Paid so far</span>
                      <span className="font-mono" data-testid="text-partial-paid-so-far">${paidSoFar.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between font-semibold">
                      <span>Remaining</span>
                      <span className="font-mono" data-testid="text-partial-remaining">${remaining.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium" htmlFor="partial-amount">Payment amount</label>
                    <Input
                      id="partial-amount"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={partialAmountInput}
                      onChange={(e) => setPartialAmountInput(e.target.value)}
                      data-testid="input-partial-amount"
                    />
                    {coversFull && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        This covers the full remaining balance — use the "Mark as paid" button instead.
                      </p>
                    )}
                  </div>
                  <div className="flex justify-between gap-2">
                    {paidSoFar > 0 ? (
                      <Button
                        variant="ghost"
                        className="text-destructive"
                        onClick={() => clearPartialMutation.mutate({ vendorName: bill.vendorName, invoiceNumber: bill.invoiceNumber })}
                        disabled={clearPartialMutation.isPending}
                        data-testid="button-clear-partial"
                      >
                        Clear partial payments
                      </Button>
                    ) : <span />}
                    <div className="flex gap-2">
                      <Button variant="outline" onClick={() => { setPartialDialogBill(null); setPartialAmountInput(""); }} data-testid="button-cancel-partial">
                        Cancel
                      </Button>
                      <Button
                        onClick={() => applyPartialMutation.mutate({ vendorName: bill.vendorName, invoiceNumber: bill.invoiceNumber, amount: entered })}
                        disabled={!enteredValid || coversFull || applyPartialMutation.isPending}
                        data-testid="button-apply-partial"
                      >
                        {applyPartialMutation.isPending ? "Applying..." : "Apply payment"}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </DialogContent>
        </Dialog>

        {/* Confirm dialog: Motion Museum move that would drag other vendor bills */}
        <Dialog open={museumMoveConfirm !== null} onOpenChange={(open) => { if (!open) setMuseumMoveConfirm(null); }}>
          <DialogContent data-testid="dialog-museum-move-confirm">
            <DialogHeader>
              <DialogTitle>Move other bills from the same vendor?</DialogTitle>
            </DialogHeader>
            {museumMoveConfirm && (
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground" data-testid="text-museum-move-warning">
                  Because vendor categories are remembered, moving the selected bill{museumMoveConfirm.ids.length === 1 ? "" : "s"} to Motion Museum
                  will also move <span className="font-semibold text-foreground">{museumMoveConfirm.extraCount} other open bill{museumMoveConfirm.extraCount === 1 ? "" : "s"}</span> from{" "}
                  {museumMoveConfirm.vendors.length === 1 ? (
                    <span className="font-semibold text-foreground">{museumMoveConfirm.vendors[0]}</span>
                  ) : (
                    <>the same vendors ({museumMoveConfirm.vendors.slice(0, 5).join(", ")}{museumMoveConfirm.vendors.length > 5 ? `, +${museumMoveConfirm.vendors.length - 5} more` : ""})</>
                  )}.
                </p>
                <div className="flex flex-col sm:flex-row justify-end gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => setMuseumMoveConfirm(null)}
                    disabled={moveToMuseumMutation.isPending}
                    data-testid="button-museum-move-cancel"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => moveToMuseumMutation.mutate({ ids: museumMoveConfirm.ids, skipVendorPropagation: true })}
                    disabled={moveToMuseumMutation.isPending}
                    data-testid="button-museum-move-only-selected"
                  >
                    Move only selected ({museumMoveConfirm.ids.length})
                  </Button>
                  <Button
                    onClick={() => moveToMuseumMutation.mutate({ ids: museumMoveConfirm.ids })}
                    disabled={moveToMuseumMutation.isPending}
                    data-testid="button-museum-move-all"
                  >
                    Move all ({museumMoveConfirm.ids.length + museumMoveConfirm.extraCount})
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Manual Forecast Items Section */}
        <Card className={sectionCardCls("manual")}>
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-semibold"><CardChevron id="manual" />Manual forecast items</h3>
              <p className="text-sm text-muted-foreground">Add recurring or one-time money in (expected deposits, owner funding) or money out (Payroll, Credit Cards) not already in AP/AR.</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={openAddOutflow}
              data-testid="button-add-outflow"
            >
              <Plus className="w-4 h-4 mr-2" />
              Add Item
            </Button>
          </div>

          {manualOutflowsData.length === 0 ? (
            <div className="text-center py-6 text-muted-foreground">
              <DollarSign className="w-10 h-10 mx-auto mb-2 opacity-50" />
              <p>No manual items. Add money in (e.g., expected deposits) or money out (e.g., Payroll).</p>
            </div>
          ) : (
            <div className="border rounded-lg overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Direction</TableHead>
                    {entitiesData.length > 1 && <TableHead>Entity</TableHead>}
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Frequency</TableHead>
                    <TableHead>Start Date</TableHead>
                    <TableHead>End Date</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {manualOutflowsData.map((outflow) => {
                    const isInflow = outflow.direction === "inflow";
                    return (
                    <TableRow key={outflow.id} data-testid={`outflow-row-${outflow.id}`}>
                      <TableCell className="font-medium">{outflow.name}</TableCell>
                      <TableCell>
                        <span className={`text-xs font-medium ${isInflow ? "text-foreground" : "text-destructive"}`} data-testid={`text-outflow-direction-${outflow.id}`}>
                          {isInflow ? "Money in" : "Money out"}
                        </span>
                      </TableCell>
                      {entitiesData.length > 1 && (
                        <TableCell className="text-xs text-muted-foreground">
                          {entityNameById.get(resolveEntityId(outflow.entityId)) || "—"}
                          {outflow.transferToEntityId != null && (
                            <span> → {entityNameById.get(outflow.transferToEntityId) || "?"}</span>
                          )}
                        </TableCell>
                      )}
                      <TableCell className="text-muted-foreground">{outflow.category || "—"}</TableCell>
                      <TableCell className={`text-right font-mono ${isInflow ? "text-foreground" : "text-destructive"}`}>
                        {isInflow ? "+" : "-"}${Number(outflow.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </TableCell>
                      <TableCell className="capitalize">{outflow.frequency}</TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(outflow.startDate), "MM/dd/yyyy")}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {outflow.endDate ? format(new Date(outflow.endDate), "MM/dd/yyyy") : "—"}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEditOutflow(outflow)}
                            data-testid={`button-edit-outflow-${outflow.id}`}
                          >
                            <Edit2 className="w-4 h-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive"
                            onClick={() => deleteOutflowMutation.mutate(outflow.id)}
                            data-testid={`button-delete-outflow-${outflow.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        {/* Typed Forecast Grid Section */}
        <Card className={sectionCardCls("typed")}>
          <div className="flex items-center justify-between mb-2">
            <div>
              <h3 className="text-lg font-semibold"><CardChevron id="typed" />Typed forecast by week</h3>
              <p className="text-sm text-muted-foreground">Type forecast amounts directly into a grid (categories × weeks), or use "Import from Excel" above. These amounts add to AR/AP and manual items in the weekly forecast.</p>
            </div>
            <Button variant="outline" size="sm" onClick={openGrid} data-testid="button-open-grid">
              <Edit2 className="w-4 h-4 mr-2" />
              Edit forecast grid
            </Button>
          </div>
        </Card>

        <Card className={sectionCardCls("plug-recon")} data-testid="card-plug-recon">
          <div className="mb-4">
            <h3 className="text-lg font-semibold"><CardChevron id="plug-recon" />Plug vs. Actuals</h3>
            <p className="text-sm text-muted-foreground">
              Each typed forecast outflow (plug) next to actual AP bills in the same week whose category matches its label. Both count in the projection, so if a real bill covers something you plugged, lower or clear the plug here. Monthly subtotals help catch bills that landed a week early or late. Nothing changes automatically.
            </p>
          </div>
          {plugReconRows.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-no-plugs">
              No typed forecast outflows yet. Use "Edit forecast grid" above to add plug amounts.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-[32rem] overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Week</TableHead>
                    <TableHead>Forecast Line</TableHead>
                    <TableHead className="text-right">Plug</TableHead>
                    <TableHead className="text-right">Actual Bills (same category)</TableHead>
                    <TableHead className="text-right">Variance</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(() => {
                    const fmtUsd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                    const byMonth = new Map<string, typeof plugReconRows>();
                    for (const r of plugReconRows) {
                      const mk = r.week.slice(0, 7);
                      if (!byMonth.has(mk)) byMonth.set(mk, []);
                      byMonth.get(mk)!.push(r);
                    }
                    const out: JSX.Element[] = [];
                    for (const [mk, rows] of Array.from(byMonth.entries())) {
                      for (const r of rows) {
                        const isEditing = plugEdit?.week === r.week && plugEdit?.label === r.label;
                        const variance = r.plug - r.actual;
                        out.push(
                          <TableRow key={`${r.week}-${r.label}`} data-testid={`row-plug-${r.week}-${r.label}`}>
                            <TableCell className="whitespace-nowrap">{format(new Date(`${r.week}T00:00:00`), "MMM d, yyyy")}</TableCell>
                            <TableCell className="font-medium">{r.label}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {isEditing ? (
                                <Input
                                  autoFocus
                                  value={plugEdit.value}
                                  onChange={(e) => setPlugEdit({ ...plugEdit, value: e.target.value })}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      const num = parseFloat(plugEdit.value.replace(/[,$]/g, ""));
                                      if (Number.isFinite(num) && num >= 0) {
                                        if (num === 0) clearPlugMutation.mutate({ week: r.week, label: r.label });
                                        else savePlugMutation.mutate({ week: r.week, label: r.label, amount: num });
                                      }
                                    }
                                    if (e.key === "Escape") setPlugEdit(null);
                                  }}
                                  className="h-8 w-28 text-right ml-auto"
                                  data-testid={`input-plug-${r.week}-${r.label}`}
                                />
                              ) : (
                                <button
                                  type="button"
                                  className="underline decoration-dotted underline-offset-4 hover:text-foreground"
                                  onClick={() => { if (!typedWritesLocked) setPlugEdit({ week: r.week, label: r.label, value: String(r.plug) }); }}
                                  title={typedWritesLocked ? "Select a single entity to edit typed forecasts" : "Click to edit this plug"}
                                  data-testid={`button-edit-plug-${r.week}-${r.label}`}
                                >
                                  {fmtUsd(r.plug)}
                                </button>
                              )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-muted-foreground">
                              {r.actual > 0 ? (
                                <button
                                  type="button"
                                  className="underline decoration-dotted underline-offset-4 hover:text-foreground"
                                  onClick={() => setPlugDrill({ week: r.week, label: r.label, apIds: r.apIds })}
                                  title="See the bills included in this amount"
                                  data-testid={`button-plug-actual-${r.week}-${r.label}`}
                                >
                                  {fmtUsd(r.actual)}
                                </button>
                              ) : "—"}
                            </TableCell>
                            <TableCell className={`text-right tabular-nums ${r.actual > 0 ? (variance < 0 ? "text-destructive font-medium" : "text-amber-600 dark:text-amber-400 font-medium") : "text-muted-foreground"}`}>
                              {r.actual > 0 ? fmtUsd(variance) : "—"}
                            </TableCell>
                            <TableCell className="text-right">
                              {isEditing ? (
                                <div className="flex justify-end gap-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2"
                                    disabled={savePlugMutation.isPending || clearPlugMutation.isPending}
                                    onClick={() => {
                                      const num = parseFloat(plugEdit.value.replace(/[,$]/g, ""));
                                      if (Number.isFinite(num) && num >= 0) {
                                        if (num === 0) clearPlugMutation.mutate({ week: r.week, label: r.label });
                                        else savePlugMutation.mutate({ week: r.week, label: r.label, amount: num });
                                      }
                                    }}
                                    data-testid={`button-save-plug-${r.week}-${r.label}`}
                                  >
                                    Save
                                  </Button>
                                  <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setPlugEdit(null)}>
                                    Cancel
                                  </Button>
                                </div>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-muted-foreground"
                                  disabled={clearPlugMutation.isPending || typedWritesLocked}
                                  onClick={() => clearPlugMutation.mutate({ week: r.week, label: r.label })}
                                  title={typedWritesLocked ? "Select a single entity to edit typed forecasts" : "Remove this week's plug from the forecast"}
                                  data-testid={`button-clear-plug-${r.week}-${r.label}`}
                                >
                                  Clear
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      }
                      const mPlug = rows.reduce((s, r) => s + r.plug, 0);
                      const mActual = rows.reduce((s, r) => s + r.actual, 0);
                      out.push(
                        <TableRow key={`subtotal-${mk}`} className="bg-muted/50 border-b-2" data-testid={`row-plug-subtotal-${mk}`}>
                          <TableCell colSpan={2} className="font-semibold">{format(new Date(`${mk}-01T00:00:00`), "MMMM yyyy")} subtotal</TableCell>
                          <TableCell className="text-right tabular-nums font-semibold">{fmtUsd(mPlug)}</TableCell>
                          <TableCell className="text-right tabular-nums font-semibold">{mActual > 0 ? fmtUsd(mActual) : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums font-semibold">{mActual > 0 ? fmtUsd(mPlug - mActual) : "—"}</TableCell>
                          <TableCell />
                        </TableRow>
                      );
                    }
                    return out;
                  })()}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        {/* Plug vs. Actuals bill drill-down */}
        <Dialog open={plugDrill !== null} onOpenChange={(open) => { if (!open) setPlugDrill(null); }}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-plug-drill">
            <DialogHeader>
              <DialogTitle>
                {plugDrill && <>Bills behind "{plugDrill.label}" — week of {format(new Date(`${plugDrill.week}T00:00:00`), "MMM d, yyyy")}</>}
              </DialogTitle>
            </DialogHeader>
            {plugDrill && (() => {
              const bills = apAgingData.filter((ap) => plugDrill.apIds.includes(ap.id));
              const total = bills.reduce((s, ap) => s + remainingFor(ap), 0);
              const fmtUsd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              return bills.length === 0 ? (
                <p className="text-sm text-muted-foreground">No bills found for this week and category.</p>
              ) : (
                <div className="flex-1 overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Due Date</TableHead>
                        <TableHead>Pay Date</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bills
                        .slice()
                        .sort((a, b) => remainingFor(b) - remainingFor(a))
                        .map((ap) => (
                          <TableRow key={ap.id} data-testid={`row-plug-drill-${ap.id}`}>
                            <TableCell className="font-medium">{ap.vendorName}</TableCell>
                            <TableCell className="text-muted-foreground">{ap.invoiceNumber}</TableCell>
                            <TableCell className="text-muted-foreground">{new Date(ap.dueDate).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</TableCell>
                            <TableCell className="text-muted-foreground">{ap.overridePayDate ? new Date(ap.overridePayDate).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">{fmtUsd(remainingFor(ap))}</TableCell>
                          </TableRow>
                        ))}
                      <TableRow className="bg-muted/50 font-semibold">
                        <TableCell colSpan={4}>Total ({bills.length} bill{bills.length === 1 ? "" : "s"})</TableCell>
                        <TableCell className="text-right tabular-nums" data-testid="text-plug-drill-total">{fmtUsd(total)}</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              );
            })()}
          </DialogContent>
        </Dialog>

        {/* Typed Forecast Grid Dialog */}
        <Dialog open={showGrid} onOpenChange={(open) => { if (!open) setShowGrid(false); }}>
          <DialogContent className="max-w-[95vw] max-h-[90vh] overflow-hidden flex flex-col" data-testid="dialog-forecast-grid">
            <DialogHeader>
              <DialogTitle>Typed forecast by week</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Enter amounts as positive numbers and set each row's direction (money in or out). Blank or 0 cells are skipped. Saving replaces forecast values for these categories and weeks. Each column is the week starting on that Sunday.
            </p>
            <div className="flex-1 overflow-auto border rounded-lg">
              <table className="w-full caption-bottom text-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead className="sticky left-0 top-0 bg-background z-30 min-w-[180px]">Category</TableHead>
                    <TableHead className="sticky top-0 bg-background z-20 min-w-[130px]">Direction</TableHead>
                    {gridWeeks.map((m) => (
                      <TableHead key={m} className="text-right min-w-[110px] sticky top-0 bg-background z-20">
                        {format(new Date(`${m}T00:00:00`), "MMM d")}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gridRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={gridWeeks.length + 2} className="text-center text-muted-foreground py-6">
                        No categories yet. Add categories first (on the Categories page or via AP).
                      </TableCell>
                    </TableRow>
                  ) : gridRows.map((row) => (
                    <TableRow key={row} data-testid={`grid-row-${row}`}>
                      <TableCell className="sticky left-0 bg-background z-10 font-medium">{row}</TableCell>
                      <TableCell>
                        <Select
                          value={gridDirections[row] ?? "outflow"}
                          onValueChange={(v) => setGridDirections((prev) => ({ ...prev, [row]: v as "inflow" | "outflow" }))}
                        >
                          <SelectTrigger className="h-8 w-[120px]" data-testid={`grid-direction-${row}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="outflow">Money out</SelectItem>
                            <SelectItem value="inflow">Money in</SelectItem>
                          </SelectContent>
                        </Select>
                      </TableCell>
                      {gridWeeks.map((m) => {
                        const key = `${row}__${m}`;
                        return (
                          <TableCell key={m} className="text-right p-1">
                            <Input
                              type="number"
                              value={gridValues[key] ?? ""}
                              onChange={(e) => setGridValues((prev) => ({ ...prev, [key]: e.target.value }))}
                              placeholder="0"
                              className="h-8 text-right font-mono"
                              data-testid={`grid-cell-${row}-${m}`}
                            />
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </table>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setShowGrid(false)} data-testid="button-cancel-grid">Cancel</Button>
              <Button onClick={saveGrid} disabled={saveGridMutation.isPending || typedWritesLocked} title={typedWritesLocked ? "Select a single entity to edit typed forecasts" : undefined} data-testid="button-save-grid">
                {saveGridMutation.isPending ? "Saving..." : "Save forecast"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Add/Edit Manual Forecast Item Dialog */}
        <Dialog open={showAddOutflow} onOpenChange={(open) => { if (!open) resetOutflowForm(); else setShowAddOutflow(true); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editingOutflowId != null ? "Edit forecast item" : "Add forecast item"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Direction</Label>
                <Select value={outflowDirection} onValueChange={(v) => setOutflowDirection(v as "inflow" | "outflow")}>
                  <SelectTrigger data-testid="select-outflow-direction">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="outflow">Money out (expense)</SelectItem>
                    <SelectItem value="inflow">Money in (deposit)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Name</Label>
                <Input
                  value={outflowName}
                  onChange={(e) => setOutflowName(e.target.value)}
                  placeholder="e.g., Payroll, Expected deposit"
                  data-testid="input-outflow-name"
                />
              </div>
              <div>
                <Label>Category (optional)</Label>
                <div className="mt-1">
                  <CategorySelect
                    value={outflowCategory || null}
                    onChange={(v) => setOutflowCategory(v ?? "")}
                    options={categoryOptions}
                    allowClear
                    placeholder="Group under a category"
                    className="h-9 w-full"
                    testid="select-outflow-category"
                  />
                </div>
              </div>
              <div>
                <Label>Amount</Label>
                <Input
                  type="number"
                  value={outflowAmount}
                  onChange={(e) => setOutflowAmount(e.target.value)}
                  placeholder="0.00"
                  data-testid="input-outflow-amount"
                />
              </div>
              {outflowDirection === "outflow" && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="outflow-must-pay"
                    checked={outflowMustPay}
                    onCheckedChange={(checked) => setOutflowMustPay(checked === true)}
                    data-testid="checkbox-outflow-must-pay"
                  />
                  <Label htmlFor="outflow-must-pay" className="flex items-center gap-1 cursor-pointer">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    Must pay (counts toward the must-pay ending balance)
                  </Label>
                </div>
              )}
              <div>
                <Label>Frequency</Label>
                <Select value={outflowFrequency} onValueChange={setOutflowFrequency}>
                  <SelectTrigger data-testid="select-outflow-frequency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="once">One-time</SelectItem>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="biweekly">Bi-weekly</SelectItem>
                    <SelectItem value="bimonthly">Bi-monthly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{outflowFrequency === "once" ? "Date" : "Start Date"}</Label>
                <Input
                  type="date"
                  value={outflowStartDate}
                  onChange={(e) => setOutflowStartDate(e.target.value)}
                  data-testid="input-outflow-start-date"
                />
              </div>
              {outflowFrequency !== "once" && (
                <div>
                  <Label>End Date (optional)</Label>
                  <Input
                    type="date"
                    value={outflowEndDate}
                    onChange={(e) => setOutflowEndDate(e.target.value)}
                    data-testid="input-outflow-end-date"
                  />
                </div>
              )}
              {entitiesData.length > 1 && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Entity</Label>
                    <Select value={outflowEntityId || String(defaultEntityId)} onValueChange={(v) => setOutflowEntityId(v)}>
                      <SelectTrigger data-testid="select-outflow-entity">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {activeEntities.map((e) => (
                          <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Transfer to (optional)</Label>
                    <Select
                      value={outflowTransferTo || "none"}
                      onValueChange={(v) => setOutflowTransferTo(v === "none" ? "" : v)}
                    >
                      <SelectTrigger data-testid="select-outflow-transfer-to">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Not a transfer</SelectItem>
                        {activeEntities
                          .filter((e) => e.id !== resolveEntityId(outflowEntityId ? parseInt(outflowEntityId) : null))
                          .map((e) => (
                            <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                    {outflowTransferTo && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Intercompany transfer: money out of the entity, into the receiver. Nets to zero in the all-entities view.
                      </p>
                    )}
                  </div>
                </div>
              )}
              <Button
                className="w-full"
                disabled={!outflowName || !outflowAmount || !outflowStartDate || addOutflowMutation.isPending || updateOutflowMutation.isPending}
                onClick={submitOutflow}
                data-testid="button-submit-outflow"
              >
                {addOutflowMutation.isPending || updateOutflowMutation.isPending
                  ? "Saving..."
                  : editingOutflowId != null ? "Save changes" : "Add item"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Payment Plan Dialog */}
        <Dialog open={planAp !== null} onOpenChange={(open) => { if (!open) setPlanAp(null); }}>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-payment-plan">
            <DialogHeader>
              <DialogTitle>Split into a Payment Plan</DialogTitle>
            </DialogHeader>
            {planAp && (
              <div className="flex flex-col gap-4 overflow-y-auto">
                <div className="rounded-md border p-3 text-sm">
                  <div className="font-medium" data-testid="text-plan-vendor">{planAp.vendorName}</div>
                  <div className="text-muted-foreground">Invoice {planAp.invoiceNumber}</div>
                  <div className="mt-1 font-mono text-destructive" data-testid="text-plan-bill-total">
                    Bill total: ${planBillTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </div>
                </div>

                {/* Split evenly helper */}
                <div className="rounded-md bg-muted/40 p-3">
                  <div className="mb-2 text-sm font-medium">Split evenly</div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex flex-col gap-1">
                      <Label className="text-xs">Payments</Label>
                      <Input
                        type="number"
                        min="1"
                        value={splitCount}
                        onChange={(e) => setSplitCount(e.target.value)}
                        className="h-8 w-20"
                        data-testid="input-split-count"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label className="text-xs">Frequency</Label>
                      <Select value={splitFrequency} onValueChange={(v) => setSplitFrequency(v as any)}>
                        <SelectTrigger className="h-8 w-32" data-testid="select-split-frequency">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="weekly">Weekly</SelectItem>
                          <SelectItem value="biweekly">Every 2 weeks</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label className="text-xs">Starting</Label>
                      <Input
                        type="date"
                        value={splitStartDate}
                        onChange={(e) => setSplitStartDate(e.target.value)}
                        className="h-8 w-40"
                        data-testid="input-split-start"
                      />
                    </div>
                    <Button variant="secondary" className="h-8" onClick={applyEvenSplit} data-testid="button-apply-split">
                      Generate
                    </Button>
                  </div>
                </div>

                {/* Installment rows */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">Installments</span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      onClick={() => setPlanRows([...planRows, { payDate: "", amount: "" }])}
                      data-testid="button-add-installment"
                    >
                      <Plus className="mr-1 h-3 w-3" /> Add
                    </Button>
                  </div>
                  {planRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-2" data-testid={`row-installment-${idx}`}>
                      <Input
                        type="date"
                        value={row.payDate}
                        onChange={(e) => {
                          const next = [...planRows];
                          next[idx] = { ...next[idx], payDate: e.target.value };
                          setPlanRows(next);
                        }}
                        className="h-8 w-44"
                        data-testid={`input-installment-date-${idx}`}
                      />
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="Amount"
                        value={row.amount}
                        onChange={(e) => {
                          const next = [...planRows];
                          next[idx] = { ...next[idx], amount: e.target.value };
                          setPlanRows(next);
                        }}
                        className="h-8 w-40 font-mono"
                        data-testid={`input-installment-amount-${idx}`}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => setPlanRows(planRows.filter((_, i) => i !== idx))}
                        data-testid={`button-remove-installment-${idx}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>

                {/* Totals */}
                <div className="flex items-center justify-between rounded-md border p-3 text-sm">
                  <span>Plan total: <span className="font-mono" data-testid="text-plan-total">${planTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span></span>
                  <span className={planRemaining === 0 ? "text-green-600" : planRemaining > 0 ? "text-amber-600" : "text-destructive"} data-testid="text-plan-remaining">
                    {planRemaining === 0
                      ? "Matches bill total"
                      : planRemaining > 0
                        ? `Unscheduled (due on bill date): $${planRemaining.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                        : `Over by: $${Math.abs(planRemaining).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                  </span>
                </div>

                <div className="flex justify-between gap-2">
                  <Button
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => clearPlanMutation.mutate({ vendorName: planAp.vendorName, invoiceNumber: planAp.invoiceNumber })}
                    disabled={clearPlanMutation.isPending}
                    data-testid="button-clear-plan"
                  >
                    Remove plan
                  </Button>
                  <div className="flex gap-2">
                    <Button variant="outline" onClick={() => setPlanAp(null)} data-testid="button-cancel-plan">
                      Cancel
                    </Button>
                    <Button onClick={savePlan} disabled={savePlanMutation.isPending} data-testid="button-save-plan">
                      {savePlanMutation.isPending ? "Saving..." : "Save plan"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Import Excel Forecast Dialog */}
        <Dialog open={showForecastImport} onOpenChange={setShowForecastImport}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-hidden flex flex-col" data-testid="dialog-forecast-import">
            <DialogHeader>
              <DialogTitle>Import Forecast from Excel</DialogTitle>
            </DialogHeader>
            <ScrollArea className="flex-1 min-h-0">
              <div className="space-y-4 pr-3">
                <div className="text-sm text-muted-foreground space-y-1">
                  <p>Copy a block of cells from Excel (including the header row) and paste it below.</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Top row = week dates (e.g. <span className="font-mono">9/7/2026</span>, <span className="font-mono">2026-09-07</span>, or <span className="font-mono">Sep 7 2026</span>). Each date is snapped to the Sunday that starts its week.</li>
                    <li>First column = category names (Payroll, Rent, Sales, etc.).</li>
                    <li>Use the option below to say whether these rows are money in or money out.</li>
                  </ul>
                  <p>By default, saving replaces any forecast you imported before. To upload money-in and money-out separately, turn on <span className="font-medium">"Add to existing forecast"</span> below so the second import doesn't wipe the first.</p>
                </div>
                <div className="flex flex-col gap-1">
                  <Label className="text-sm">These rows are</Label>
                  <Select value={forecastImportMode} onValueChange={(v) => setForecastImportMode(v as any)}>
                    <SelectTrigger className="w-full sm:w-72" data-testid="select-forecast-import-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sign">By sign (negative = money out)</SelectItem>
                      <SelectItem value="outflows">All outflows (money out)</SelectItem>
                      <SelectItem value="inflows">All inflows (money in)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {forecastImportMode === "outflows"
                      ? "Every pasted number will be treated as money going out — no minus signs needed."
                      : forecastImportMode === "inflows"
                        ? "Every pasted number will be treated as money coming in."
                        : "Positive numbers are money in; negative numbers (or numbers in parentheses) are money out."}
                  </p>
                </div>
                <label className="flex items-start gap-2 cursor-pointer" data-testid="checkbox-forecast-merge-label">
                  <Checkbox
                    checked={forecastImportMerge}
                    onCheckedChange={(v) => setForecastImportMerge(v === true)}
                    data-testid="checkbox-forecast-merge"
                    className="mt-0.5"
                  />
                  <span className="text-sm">
                    Add to existing forecast
                    <span className="block text-xs text-muted-foreground">
                      Keep what's already imported and only update the categories in this paste. Leave off to replace the whole forecast.
                    </span>
                  </span>
                </label>
                <Textarea
                  value={forecastPasteText}
                  onChange={(e) => setForecastPasteText(e.target.value)}
                  placeholder={"Category\t9/7/2026\t9/14/2026\t9/21/2026\nSales\t30000\t32000\t31000\nPayroll\t-15000\t-15000\t-15000\nRent\t-2000\t0\t0"}
                  className="font-mono text-xs min-h-[160px]"
                  data-testid="input-forecast-paste"
                />
                {forecastPasteText.trim() !== "" && (
                  <div className="space-y-2">
                    {parsedForecast.error ? (
                      <p className="text-sm text-destructive" data-testid="text-forecast-parse-error">{parsedForecast.error}</p>
                    ) : (
                      <p className="text-sm text-foreground" data-testid="text-forecast-parse-summary">
                        Found {parsedForecast.rows.length} values across {parsedForecast.weeks.length} week{parsedForecast.weeks.length === 1 ? "" : "s"}: {parsedForecast.weeks.join(", ")}
                      </p>
                    )}
                    {parsedForecast.unmatched.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        Skipped unrecognized column header{parsedForecast.unmatched.length === 1 ? "" : "s"}: {parsedForecast.unmatched.join(", ")}
                      </p>
                    )}
                    {parsedForecast.rows.length > 0 && (
                      <div className="border rounded-lg overflow-hidden max-h-60 overflow-y-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Week</TableHead>
                              <TableHead>Category</TableHead>
                              <TableHead className="text-right">Amount</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {parsedForecast.rows.map((r, i) => (
                              <TableRow key={i} data-testid={`row-forecast-preview-${i}`}>
                                <TableCell className="font-mono text-xs">{format(new Date(`${r.month}T00:00:00`), "MMM d")}</TableCell>
                                <TableCell className="text-sm">{r.label}</TableCell>
                                <TableCell className={`text-right font-mono text-sm ${r.amount >= 0 ? "text-foreground" : "text-destructive"}`}>
                                  ${r.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </ScrollArea>
            <div className="flex justify-end gap-2 pt-2 border-t mt-2">
              <Button variant="ghost" onClick={() => setShowForecastImport(false)} data-testid="button-forecast-cancel">Cancel</Button>
              <Button
                onClick={() => saveForecastMutation.mutate({ forecasts: parsedForecast.rows, mode: forecastImportMerge ? "merge" : "replace" })}
                disabled={parsedForecast.rows.length === 0 || !!parsedForecast.error || saveForecastMutation.isPending}
                data-testid="button-forecast-save"
              >
                {saveForecastMutation.isPending
                  ? "Saving..."
                  : `${forecastImportMerge ? "Add" : "Save"} ${parsedForecast.rows.length} values`}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* AR Aging Section */}
        <Card className={sectionCardCls("ar-aging")}>
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-lg font-semibold"><CardChevron id="ar-aging" />Accounts Receivable Aging</h3>
              <p className="text-sm text-muted-foreground">Import the aging detail to forecast collections. Optionally import each customer's average days to pay (missing customers default to net 30).</p>
            </div>
            <div className="flex items-center gap-2">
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
                size="sm"
                onClick={() => historyFileRef.current?.click()}
                disabled={importHistoryMutation.isPending}
                data-testid="button-import-history"
              >
                <Upload className="w-4 h-4 mr-2" />
                {importHistoryMutation.isPending ? "Importing..." : "Import Avg Days to Pay"}
              </Button>
              <input
                ref={arFileRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleArFileChange}
                data-testid="input-ar-file"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => arFileRef.current?.click()}
                disabled={importArMutation.isPending}
                data-testid="button-import-ar"
              >
                <Upload className="w-4 h-4 mr-2" />
                {importArMutation.isPending ? "Importing..." : "Import Aging"}
              </Button>
              {arAgingData.length > 0 && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => clearArMutation.mutate()}
                  disabled={clearArMutation.isPending}
                  data-testid="button-clear-ar"
                >
                  <Trash2 className="w-4 h-4 mr-2" />
                  Clear All
                </Button>
              )}
            </div>
          </div>

          {entitiesData.length > 1 && arAgingAll.length > 0 && (
            <details className="mb-4 border rounded-lg p-3">
              <summary className="text-sm font-medium cursor-pointer" data-testid="summary-ar-entity-assign">
                Assign customers to entities ({Array.from(new Set(arAgingAll.map(a => a.customerName.trim()))).length} customers — unassigned default to {entityNameById.get(defaultEntityId) || "the default entity"})
              </summary>
              <div className="mt-3 max-h-64 overflow-y-auto space-y-1 pr-2">
                {Array.from(new Map(arAgingAll.map(a => [normalizeVendorKey(a.customerName), a.customerName.trim()])).entries())
                  .sort((a, b) => a[1].localeCompare(b[1]))
                  .map(([key, displayName]) => {
                    const assigned = arCustomerEntityMap.get(key);
                    return (
                      <div key={key} className="flex items-center justify-between gap-2 text-sm">
                        <span className="truncate">{displayName}</span>
                        <Select
                          value={assigned != null ? String(assigned) : "default"}
                          onValueChange={(v) =>
                            saveArCustomerEntityMutation.mutate({
                              customerName: displayName,
                              entityId: v === "default" ? null : parseInt(v),
                            })
                          }
                        >
                          <SelectTrigger className="w-52 h-8" data-testid={`select-ar-entity-${key}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="default">{entityNameById.get(defaultEntityId) || "Default"} (default)</SelectItem>
                            {activeEntities.filter(e => e.id !== defaultEntityId).map((e) => (
                              <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })}
              </div>
            </details>
          )}

          {arAgingData.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <FileSpreadsheet className="w-10 h-10 mx-auto mb-2 opacity-50" />
              <p>No AR aging data. Import a CSV to get started.</p>
              <p className="text-xs mt-1">Expected columns: Customer Name, Invoice Number, Invoice Date, Due Date, Amount</p>
            </div>
          ) : (
            <ScrollArea className="h-[400px]">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Invoice #</TableHead>
                    <TableHead>Invoice Date</TableHead>
                    <TableHead>Due Date</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Days Past Due</TableHead>
                    <TableHead>Avg Days to Pay</TableHead>
                    <TableHead>Projected Collection</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {arWithProjectedDates.map((ar) => (
                    <TableRow key={ar.id} data-testid={`ar-row-${ar.id}`} className={(ar.inCollections || ar.writtenOff || Number(ar.amount) <= 0 || isExcludedArPub(ar.pubs)) ? "opacity-60" : ""}>
                      <TableCell className="font-medium">
                        {ar.customerName}
                        {ar.inCollections && (
                          <Badge variant="outline" className="ml-2 text-destructive border-destructive" data-testid={`badge-collections-${ar.id}`}>
                            In Collections
                          </Badge>
                        )}
                        {ar.writtenOff && (
                          <Badge variant="outline" className="ml-2 text-destructive border-destructive" data-testid={`badge-writeoff-${ar.id}`}>
                            Written Off
                          </Badge>
                        )}
                        {!ar.inCollections && !ar.writtenOff && Number(ar.amount) <= 0 && (
                          <Badge variant="outline" className="ml-2 text-muted-foreground" data-testid={`badge-credit-${ar.id}`}>
                            Credit on account
                          </Badge>
                        )}
                        {!ar.inCollections && !ar.writtenOff && Number(ar.amount) > 0 && isExcludedArPub(ar.pubs) && (
                          <Badge variant="outline" className="ml-2 text-muted-foreground" data-testid={`badge-excluded-pub-${ar.id}`}>
                            Excluded Pub
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{ar.invoiceNumber}</TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(ar.invoiceDate), "MM/dd/yyyy")}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(ar.dueDate), "MM/dd/yyyy")}
                      </TableCell>
                      <TableCell className={`text-right font-mono ${Number(ar.amount) < 0 ? "text-muted-foreground" : "text-foreground"}`}>
                        ${Number(ar.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </TableCell>
                      <TableCell className={`font-mono ${(ar.daysPastDue || 0) > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                        {ar.daysPastDue || 0}
                      </TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {`${ar.avgDaysToPay}d`}
                      </TableCell>
                      <TableCell className="font-mono font-semibold text-primary">
                        {ar.inCollections
                          ? <span className="text-muted-foreground">Excluded</span>
                          : ar.writtenOff
                            ? <span className="text-muted-foreground">Written off</span>
                            : Number(ar.amount) <= 0
                              ? <span className="text-muted-foreground">Credit</span>
                              : isExcludedArPub(ar.pubs)
                                ? <span className="text-muted-foreground">Excluded</span>
                                : format(ar.projectedCollectionDate, "MM/dd/yyyy")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          )}
          {arAgingData.length > 0 && (
            <div className="mt-3 flex justify-end text-sm text-muted-foreground">
              Total: <span className="font-semibold text-foreground ml-1" data-testid="text-ar-total">
                ${arAgingData.reduce((sum, ar) => sum + Number(ar.amount), 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span>
            </div>
          )}
        </Card>

        {/* Customer Payment History */}
        {customerHistory.length > 0 && (
          <Card className={sectionCardCls("history")}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-semibold"><CardChevron id="history" />Customer Payment History</h3>
              <span className="text-sm text-muted-foreground" data-testid="text-customer-history-count">{customerHistory.length} customers</span>
            </div>
            <p className="text-sm text-muted-foreground mb-3">Average days each customer takes to pay from the invoice date, imported in the Accounts Receivable Aging section above. Customers without a number default to net 30.</p>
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
                    <TableRow key={ch.id} data-testid={`customer-history-row-${ch.id}`}>
                      <TableCell className="font-medium">{ch.customerName}</TableCell>
                      <TableCell className="text-right font-mono">{ch.avgDaysToPay}</TableCell>
                      <TableCell className="text-right font-mono">{ch.invoiceCount}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {ch.lastUpdated ? format(new Date(ch.lastUpdated), "MMM d, yyyy") : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          </Card>
        )}
      </main>
    </div>
  );
}
