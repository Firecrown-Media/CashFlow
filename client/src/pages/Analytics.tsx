import { useState, useMemo, useRef } from "react";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { format, startOfWeek, endOfWeek, eachDayOfInterval, subWeeks, subDays, subMonths, startOfMonth, endOfMonth, startOfYear } from "date-fns";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell, ReferenceLine } from "recharts";
import { Sidebar } from "@/components/Sidebar";
import { useTransactions } from "@/hooks/use-transactions";
import { useCategories } from "@/hooks/use-categories";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Loader2, AlertCircle, X, ArrowUp, ArrowDown, ArrowUpDown, Download, Plus, Trash2, Pencil, Upload, ChevronDown } from "lucide-react";
import { PnlImportDialog } from "@/components/PnlImportDialog";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Subsidiary, Transaction, MonthlyCashBalance, WeeklyForecast, PnlEntry, Category, Entity } from "@shared/schema";
import { matchesSubsidiaryFilter, resolveEntityFilterForSubsidiary, computeCvpYtdNetCash, computeMonthlyCashFlows } from "@shared/analytics-scope";

type MonthlyCashPoint = {
  month: string;
  monthKey: string;
  inflow: number;
  outflow: number;
  cashBalance: number | null;
  inflowTxns: Transaction[];
  outflowTxns: Transaction[];
};

type MonthDotProps = {
  cx?: number;
  cy?: number;
  index?: number;
  payload?: MonthlyCashPoint;
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export default function Analytics() {
  const { data: transactions, isLoading, error } = useTransactions();
  const { data: categories } = useCategories();
  const { data: subsidiaries } = useQuery<Subsidiary[]>({ queryKey: ["/api/subsidiaries"] });
  const { data: forecastEntities } = useQuery<Entity[]>({ queryKey: ["/api/entities"] });
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [datePreset, setDatePreset] = useState<string>("all");
  const [subsidiaryFilter, setSubsidiaryFilter] = useState<string>("all");
  
  // Drill-down state for viewing transactions behind chart segments
  const [drilldownOpen, setDrilldownOpen] = useState(false);
  const [drilldownTitle, setDrilldownTitle] = useState("");
  const [drilldownTransactions, setDrilldownTransactions] = useState<Transaction[]>([]);
  const [drilldownSortField, setDrilldownSortField] = useState<"date" | "amount" | "description" | "category">("date");
  const [drilldownSortDirection, setDrilldownSortDirection] = useState<"asc" | "desc">("desc");
  const [drilldownBreakdown, setDrilldownBreakdown] = useState<Array<{ category: string; total: number; count: number }> | null>(null);
  const [drilldownCategoryFilter, setDrilldownCategoryFilter] = useState<string>("all");
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const { toast } = useToast();
  const { data: monthlyBalances = [] } = useQuery<MonthlyCashBalance[]>({
    queryKey: ["/api/monthly-cash-balances"],
  });
  const [balanceMonthInput, setBalanceMonthInput] = useState<string>(format(new Date(), "yyyy-MM"));
  const [balanceAmountInput, setBalanceAmountInput] = useState<string>("");

  const saveBalanceMutation = useMutation({
    mutationFn: async (payload: { month: string; amount: string }) => {
      const res = await apiRequest("POST", "/api/monthly-cash-balances", payload);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-cash-balances"] });
      setBalanceAmountInput("");
      toast({ title: "Month-end balance saved" });
    },
    onError: (err: any) => {
      toast({ title: "Failed to save balance", description: err.message, variant: "destructive" });
    },
  });

  const deleteBalanceMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/monthly-cash-balances/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-cash-balances"] });
      toast({ title: "Balance removed" });
    },
  });

  const handleSaveBalance = () => {
    if (!/^\d{4}-\d{2}$/.test(balanceMonthInput)) {
      toast({ title: "Invalid month", description: "Use the month picker", variant: "destructive" });
      return;
    }
    const parsed = parseFloat(balanceAmountInput.replace(/[,$]/g, ""));
    if (isNaN(parsed)) {
      toast({ title: "Invalid amount", variant: "destructive" });
      return;
    }
    saveBalanceMutation.mutate({ month: balanceMonthInput, amount: String(parsed) });
  };

  const balancesByMonth = useMemo(() => {
    const map = new Map<string, MonthlyCashBalance>();
    monthlyBalances.forEach((b) => map.set(b.month, b));
    return map;
  }, [monthlyBalances]);

  const sortedBalances = useMemo(
    () => [...monthlyBalances].sort((a, b) => b.month.localeCompare(a.month)),
    [monthlyBalances],
  );

  // --- Forecast vs Actual (weekly) ---
  // Sunday week-start, matching the Cash Forecast tab's weekly buckets.
  const [fvaWeekStart, setFvaWeekStart] = useState<string>(
    format(startOfWeek(new Date(), { weekStartsOn: 1 }), "yyyy-MM-dd"),
  );
  const [fvaCategoryFilter, setFvaCategoryFilter] = useState<string>("all");
  const [fvaSearch, setFvaSearch] = useState<string>("");
  const [fvaForecastDrafts, setFvaForecastDrafts] = useState<Record<number, string>>({});
  const [fvaSortField, setFvaSortField] = useState<"category" | "forecast" | "actual" | "variance">("category");
  const [fvaSortDir, setFvaSortDir] = useState<"asc" | "desc">("asc");

  const now = new Date();
  const [yoyThroughMonth, setYoyThroughMonth] = useState<number>(now.getUTCMonth() + 1); // 1-12
  const [yoyCurrentYear, setYoyCurrentYear] = useState<number>(now.getUTCFullYear());
  const [yoyPriorYear, setYoyPriorYear] = useState<number>(now.getUTCFullYear() - 1);

  const [cvpMonth, setCvpMonth] = useState<string>(() => format(new Date(), "yyyy-MM"));
  const [pnlImportOpen, setPnlImportOpen] = useState(false);
  const [cvpDrafts, setCvpDrafts] = useState<Record<number, string>>({});
  const [cvpSearch, setCvpSearch] = useState<string>("");
  const [cvpSortField, setCvpSortField] = useState<"category" | "pnl" | "cash" | "variance" | "ytdPnl" | "ytdCash" | "ytdVariance">("category");
  const [cvpSortDir, setCvpSortDir] = useState<"asc" | "desc">("asc");
  const toggleCvpSort = (field: "category" | "pnl" | "cash" | "variance" | "ytdPnl" | "ytdCash" | "ytdVariance") => {
    if (cvpSortField === field) {
      setCvpSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setCvpSortField(field);
      setCvpSortDir(field === "category" ? "asc" : "desc");
    }
  };
  const toggleFvaSort = (field: "category" | "forecast" | "actual" | "variance") => {
    if (fvaSortField === field) {
      setFvaSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setFvaSortField(field);
      setFvaSortDir(field === "category" ? "asc" : "desc");
    }
  };

  // Categories to exclude from this section's actuals (matched by name, case-insensitive).
  const fvaExcludedCategoryIds = useMemo(() => {
    const excluded = new Set<number>();
    (categories ?? []).forEach((c) => {
      const n = c.name.trim().toLowerCase();
      if (n === "internal" || n === "owners loan" || n === "owner's loan" || n === "motion museum") excluded.add(c.id);
    });
    return excluded;
  }, [categories]);


  const { data: allPnlEntries = [] } = useQuery<PnlEntry[]>({
    queryKey: ["/api/pnl-entries"],
  });

  const savePnlMutation = useMutation({
    mutationFn: async (payload: { month: string; categoryId: number; amount: string }) => {
      const res = await apiRequest("POST", "/api/pnl-entries", payload);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/pnl-entries"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to save P&L amount", description: err.message, variant: "destructive" });
    },
  });

  const handleSavePnl = (categoryId: number) => {
    const raw = cvpDrafts[categoryId];
    if (raw === undefined) return;
    const parsed = parseFloat(String(raw).replace(/[,$]/g, ""));
    if (isNaN(parsed)) {
      toast({ title: "Amount must be a number", variant: "destructive" });
      return;
    }
    savePnlMutation.mutate(
      { month: cvpMonth, categoryId, amount: String(parsed) },
      {
        onSuccess: () => {
          setCvpDrafts((prev) => {
            const next = { ...prev };
            delete next[categoryId];
            return next;
          });
        },
      },
    );
  };

  const { data: allWeeklyForecasts = [] } = useQuery<WeeklyForecast[]>({
    queryKey: ["/api/weekly-forecasts"],
  });

  const fvaEntityScope = useMemo(
    () => resolveEntityFilterForSubsidiary(subsidiaryFilter, subsidiaries ?? [], forecastEntities ?? []),
    [subsidiaryFilter, subsidiaries, forecastEntities],
  );

  const selectedSubsidiaryName = useMemo(() => {
    if (subsidiaryFilter === "all") return null;
    if (subsidiaryFilter === "none") return "No Subsidiary";
    const ids = subsidiaryFilter.split(",").map(Number);
    const names = subsidiaries?.filter((s) => ids.includes(s.id)).map((s) => s.name) ?? [];
    return names.length > 2 ? `${names.length} subsidiaries` : names.join(" and ") || null;
  }, [subsidiaryFilter, subsidiaries]);

  // weekly_forecasts uses entity 0 for the default (Firecrown) entity, matching
  // the project's existing default-entity storage convention.
  const fvaManualEntityIds = useMemo<number[] | null>(() => {
    if (subsidiaryFilter === "all") return null;
    if (subsidiaryFilter === "none" || fvaEntityScope == null || fvaEntityScope === "all") return [];
    const ids = Array.isArray(fvaEntityScope) ? fvaEntityScope : [fvaEntityScope];
    return ids.map((id) => forecastEntities?.find((entity) => entity.id === id)?.isDefault ? 0 : id);
  }, [subsidiaryFilter, fvaEntityScope, forecastEntities]);
  const fvaEditableEntityId = fvaManualEntityIds?.length === 1 ? fvaManualEntityIds[0] : null;
  const fvaForecastsForWeek = useMemo(
    () => allWeeklyForecasts.filter(
      (forecast) =>
        forecast.weekStart === fvaWeekStart
        && (fvaManualEntityIds === null || fvaManualEntityIds.includes(forecast.entityId)),
    ),
    [allWeeklyForecasts, fvaWeekStart, fvaManualEntityIds],
  );

  const saveForecastMutation = useMutation({
    mutationFn: async (payload: { weekStart: string; entityId: number; categoryId: number; amount: string }) => {
      const res = await apiRequest("POST", "/api/weekly-forecasts", payload);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/weekly-forecasts"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to save forecast", description: err.message, variant: "destructive" });
    },
  });

  const fvaWeekRange = useMemo(() => {
    const [y, m, d] = fvaWeekStart.split("-").map(Number);
    const start = new Date(y, (m ?? 1) - 1, d ?? 1);
    const end = endOfWeek(start, { weekStartsOn: 1 });
    return { start, end };
  }, [fvaWeekStart]);

  // Manual Forecast vs Actual keeps its historical Monday–Sunday buckets.
  const txnInFvaWeek = (dateValue: string | Date) => {
    const d = new Date(dateValue);
    const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const wk = new Date(local);
    wk.setDate(wk.getDate() - ((wk.getDay() + 6) % 7));
    return format(wk, "yyyy-MM-dd") === fvaWeekStart;
  };

  // Actual magnitude per category id (-1 = uncategorized) for the week.
  const fvaActualsByCategory = useMemo(() => {
    const result = new Map<number, number>();
    const uncategorizedKey = -1;
    if (!transactions) return result;
    for (const t of transactions) {
      if (!txnInFvaWeek(t.date)) continue;
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) continue;
      if (t.categoryId != null && fvaExcludedCategoryIds.has(t.categoryId)) continue;
      const key = t.categoryId ?? uncategorizedKey;
      result.set(key, (result.get(key) ?? 0) + Math.abs(Number(t.amount)));
    }
    return result;
  }, [transactions, fvaWeekStart, fvaExcludedCategoryIds, subsidiaryFilter]);

  // Classify each category as income (inflow) or expense (outflow) based on
  // the sign / type of its historical transactions. Used to flip variance
  // colors so that missing forecasted income shows as red.
  const fvaCategoryIsIncome = useMemo(() => {
    const map = new Map<number, boolean>();
    if (!transactions) return map;
    const tally = new Map<number, { inflow: number; outflow: number }>();
    for (const t of transactions) {
      if (t.categoryId == null) continue;
      const entry = tally.get(t.categoryId) ?? { inflow: 0, outflow: 0 };
      const amt = Number(t.amount);
      if (t.type === "inflow" || amt > 0) entry.inflow += Math.abs(amt);
      else entry.outflow += Math.abs(amt);
      tally.set(t.categoryId, entry);
    }
    tally.forEach((v, id) => map.set(id, v.inflow > v.outflow));
    return map;
  }, [transactions]);

  const fvaRows = useMemo(() => {
    const cats = categories ?? [];
    const catMap = new Map<number, Category>(cats.map((category) => [category.id, category]));
    const forecastMap = new Map<number, number>();
    fvaForecastsForWeek.forEach((forecast) => {
      forecastMap.set(forecast.categoryId, (forecastMap.get(forecast.categoryId) ?? 0) + Number(forecast.amount));
    });

    const ids = new Set<number>();
    cats.forEach((category) => {
      if (!fvaExcludedCategoryIds.has(category.id)) ids.add(category.id);
    });
    fvaForecastsForWeek.forEach((forecast) => {
      if (!fvaExcludedCategoryIds.has(forecast.categoryId)) ids.add(forecast.categoryId);
    });
    fvaActualsByCategory.forEach((_amount, categoryId) => {
      if (categoryId === -1 || !fvaExcludedCategoryIds.has(categoryId)) ids.add(categoryId);
    });

    return Array.from(ids).map((id) => {
      const forecast = forecastMap.get(id) ?? 0;
      const actual = fvaActualsByCategory.get(id) ?? 0;
      const isIncome = fvaCategoryIsIncome.get(id) ?? false;
      return {
        categoryId: id,
        categoryName: id === -1 ? "Uncategorized" : catMap.get(id)?.name ?? `Category ${id}`,
        forecast,
        actual,
        variance: actual - forecast,
        isIncome,
      };
    }).sort((a, b) => a.categoryName.localeCompare(b.categoryName));
  }, [categories, fvaForecastsForWeek, fvaActualsByCategory, fvaCategoryIsIncome, fvaExcludedCategoryIds]);

  // Net cash for the week: add up all inflows and all outflows, then net the
  // two — for both forecast and actuals.
  const fvaNetCash = useMemo(() => {
    // Forecast totals are summed from the displayed rows so the table always
    // reconciles to the net — rows are engine-derived per category, with the
    // same excluded-category policy applied on both forecast and actual sides.
    let forecastIn = 0, forecastOut = 0;
    for (const r of fvaRows) {
      if (r.isIncome) forecastIn += r.forecast;
      else forecastOut += r.forecast;
    }
    // Actuals are read straight from transaction signs so the net is exact —
    // this includes uncategorized transactions and ignores classification.
    let actualIn = 0, actualOut = 0;
    if (transactions) {
      for (const t of transactions) {
        if (!txnInFvaWeek(t.date)) continue;
        if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) continue;
        if (t.categoryId != null && fvaExcludedCategoryIds.has(t.categoryId)) continue;
        const amt = Number(t.amount);
        if (t.type === "inflow" || amt > 0) actualIn += Math.abs(amt);
        else actualOut += Math.abs(amt);
      }
    }
    return {
      forecastIn,
      forecastOut,
      actualIn,
      actualOut,
      netForecast: forecastIn - forecastOut,
      netActual: actualIn - actualOut,
    };
  }, [fvaRows, transactions, fvaWeekStart, fvaExcludedCategoryIds, subsidiaryFilter]);

  const fvaFilteredRows = useMemo(() => {
    let rows = fvaRows;
    if (fvaCategoryFilter !== "all") {
      rows = rows.filter((r) => r.categoryId === Number(fvaCategoryFilter));
    }
    const q = fvaSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) => r.categoryName.toLowerCase().includes(q));
    } else {
      // Default view: only categories with a forecast or actual greater than the
      // significance threshold so the chart and table stay readable.
      const THRESHOLD = 20000;
      rows = rows.filter((r) => r.forecast > THRESHOLD || r.actual > THRESHOLD);
    }
    const dir = fvaSortDir === "asc" ? 1 : -1;
    const sorted = [...rows].sort((a, b) => {
      if (fvaSortField === "category") return a.categoryName.localeCompare(b.categoryName) * dir;
      if (fvaSortField === "forecast") return (a.forecast - b.forecast) * dir;
      if (fvaSortField === "actual") return (a.actual - b.actual) * dir;
      return (a.variance - b.variance) * dir;
    });
    return sorted;
  }, [fvaRows, fvaCategoryFilter, fvaSearch, fvaSortField, fvaSortDir]);

  const fvaChartData = useMemo(() => {
    const round = (n: number) => Math.round(n * 100) / 100;
    return fvaFilteredRows.map((r) => ({
      category: r.categoryName,
      Forecast: round(r.forecast),
      Actual: round(r.actual),
    }));
  }, [fvaFilteredRows]);

  const fvaHasChartData = fvaChartData.some((d) => d.Forecast !== 0 || d.Actual !== 0);

  const handleSaveForecast = (categoryId: number) => {
    const raw = fvaForecastDrafts[categoryId];
    if (raw === undefined || fvaEditableEntityId === null || categoryId < 0) return;
    const parsed = parseFloat(raw.replace(/[,$]/g, ""));
    if (isNaN(parsed)) {
      toast({ title: "Invalid amount", variant: "destructive" });
      return;
    }
    saveForecastMutation.mutate(
      { weekStart: fvaWeekStart, entityId: fvaEditableEntityId, categoryId, amount: String(parsed) },
      {
        onSuccess: () => {
          setFvaForecastDrafts((prev) => {
            const next = { ...prev };
            delete next[categoryId];
            return next;
          });
          toast({ title: "Forecast saved" });
        },
      },
    );
  };

  const shiftFvaWeek = (deltaWeeks: number) => {
    const [y, m, d] = fvaWeekStart.split("-").map(Number);
    const start = new Date(y, (m ?? 1) - 1, d ?? 1);
    start.setDate(start.getDate() + deltaWeeks * 7);
    setFvaWeekStart(format(startOfWeek(start, { weekStartsOn: 1 }), "yyyy-MM-dd"));
  };

  const openDrilldown = (
    title: string,
    txns: Transaction[],
    breakdown?: Array<{ category: string; total: number; count: number }>,
  ) => {
    setDrilldownTitle(title);
    setDrilldownTransactions(txns);
    setDrilldownBreakdown(breakdown && breakdown.length > 0 ? breakdown : null);
    setDrilldownCategoryFilter("all");
    setDrilldownOpen(true);
  };

  const handleDrilldownOpenChange = (open: boolean) => {
    setDrilldownOpen(open);
    if (!open) {
      setDrilldownCategoryFilter("all");
      setDrilldownBreakdown(null);
    }
  };
  const reportRef = useRef<HTMLDivElement>(null);

  const [exportingCardKey, setExportingCardKey] = useState<string | null>(null);

  const buildRangeLabel = () =>
    startDate && endDate
      ? `Range: ${startDate} to ${endDate}`
      : startDate
        ? `Range: from ${startDate}`
        : endDate
          ? `Range: until ${endDate}`
          : "Range: All time";

  const exportCardAsPdf = async (
    e: React.MouseEvent<HTMLButtonElement>,
    title: string,
    key: string,
  ) => {
    if (exportingCardKey || isExportingPdf) return;
    const cardEl = (e.currentTarget.closest("[data-pdf-card]") as HTMLElement | null);
    if (!cardEl) return;
    setExportingCardKey(key);
    try {
      const canvas = await html2canvas(cardEl, {
        backgroundColor: "#ffffff",
        scale: 2,
        useCORS: true,
        ignoreElements: (el) => el instanceof HTMLElement && el.hasAttribute("data-pdf-hide"),
      });
      const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 24;
      const contentWidth = pageWidth - margin * 2;

      pdf.setFontSize(16);
      pdf.text(`CashTrack — ${title}`, margin, margin + 4);
      pdf.setFontSize(10);
      pdf.setTextColor(120);
      const today = format(new Date(), "MMMM d, yyyy");
      pdf.text(`Generated ${today}  •  ${buildRangeLabel()}`, margin, margin + 22);
      pdf.setTextColor(0);

      const cursorY = margin + 44;
      const availableH = pageHeight - cursorY - margin;
      let imgWidth = contentWidth;
      let imgHeight = (canvas.height * imgWidth) / canvas.width;
      if (imgHeight > availableH) {
        imgHeight = availableH;
        imgWidth = (canvas.width * imgHeight) / canvas.height;
      }
      const imgX = margin + (contentWidth - imgWidth) / 2;
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.9), "JPEG", imgX, cursorY, imgWidth, imgHeight);

      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      pdf.save(`cashtrack-${slug}-${format(new Date(), "yyyy-MM-dd")}.pdf`);
    } catch (err) {
      console.error("Single-card PDF export failed:", err);
    } finally {
      setExportingCardKey(null);
    }
  };

  const renderCardPdfButton = (title: string, key: string) => (
    <Button
      variant="ghost"
      size="sm"
      onClick={(e) => exportCardAsPdf(e, title, key)}
      disabled={exportingCardKey !== null || isExportingPdf}
      data-testid={`button-export-${key}`}
      data-pdf-hide
      title={`Download ${title} as PDF`}
    >
      {exportingCardKey === key ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : (
        <Download className="w-4 h-4" />
      )}
    </Button>
  );

  const handleExportPdf = async () => {
    if (!reportRef.current || isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const cards = Array.from(
        reportRef.current.querySelectorAll<HTMLElement>("[data-pdf-card]"),
      );
      if (cards.length === 0) return;

      const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 32;
      const contentWidth = pageWidth - margin * 2;

      pdf.setFontSize(18);
      pdf.text("CashTrack — Analytics Report", margin, margin + 4);
      pdf.setFontSize(10);
      pdf.setTextColor(120);
      const today = format(new Date(), "MMMM d, yyyy");
      pdf.text(`Generated ${today}  •  ${buildRangeLabel()}`, margin, margin + 22);
      pdf.setTextColor(0);

      let cursorY = margin + 44;

      for (const card of cards) {
        const canvas = await html2canvas(card, {
          backgroundColor: "#ffffff",
          scale: 2,
          useCORS: true,
          ignoreElements: (el) => el instanceof HTMLElement && el.hasAttribute("data-pdf-hide"),
        });
        const imgData = canvas.toDataURL("image/jpeg", 0.85);
        let imgWidth = contentWidth;
        let imgHeight = (canvas.height * imgWidth) / canvas.width;
        const maxHeightOnPage = pageHeight - margin * 2;

        if (cursorY + imgHeight > pageHeight - margin) {
          pdf.addPage();
          cursorY = margin;
        }
        if (imgHeight > maxHeightOnPage) {
          imgHeight = maxHeightOnPage;
          imgWidth = (canvas.width * imgHeight) / canvas.height;
        }
        const imgX = margin + (contentWidth - imgWidth) / 2;

        pdf.addImage(imgData, "JPEG", imgX, cursorY, imgWidth, imgHeight);
        cursorY += imgHeight + 16;
      }

      const filename = `cashtrack-analytics-${format(new Date(), "yyyy-MM-dd")}.pdf`;
      pdf.save(filename);
    } catch (err) {
      console.error("PDF export failed:", err);
    } finally {
      setIsExportingPdf(false);
    }
  };

  const toggleDrilldownSort = (field: "date" | "amount" | "description" | "category") => {
    if (drilldownSortField === field) {
      setDrilldownSortDirection(prev => (prev === "asc" ? "desc" : "asc"));
    } else {
      setDrilldownSortField(field);
      setDrilldownSortDirection(field === "date" || field === "amount" ? "desc" : "asc");
    }
  };

  const filteredDrilldownTransactions = useMemo(() => {
    if (!drilldownBreakdown || drilldownCategoryFilter === "all") return drilldownTransactions;
    return drilldownTransactions.filter(t => {
      const name = categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized";
      return name === drilldownCategoryFilter;
    });
  }, [drilldownTransactions, drilldownBreakdown, drilldownCategoryFilter, categories]);

  const sortedDrilldownTransactions = useMemo(() => {
    const arr = [...filteredDrilldownTransactions];
    const dir = drilldownSortDirection === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      switch (drilldownSortField) {
        case "date":
          return (new Date(a.date).getTime() - new Date(b.date).getTime()) * dir;
        case "amount":
          return (Math.abs(Number(a.amount)) - Math.abs(Number(b.amount))) * dir;
        case "description":
          return (a.description ?? "").localeCompare(b.description ?? "") * dir;
        case "category": {
          const an = categories?.find(c => c.id === a.categoryId)?.name ?? "Uncategorized";
          const bn = categories?.find(c => c.id === b.categoryId)?.name ?? "Uncategorized";
          return an.localeCompare(bn) * dir;
        }
        default:
          return 0;
      }
    });
    return arr;
  }, [filteredDrilldownTransactions, drilldownSortField, drilldownSortDirection, categories]);

  const renderSortIcon = (field: "date" | "amount" | "description" | "category") => {
    if (drilldownSortField !== field) return <ArrowUpDown className="w-3 h-3 ml-1 opacity-40" />;
    return drilldownSortDirection === "asc"
      ? <ArrowUp className="w-3 h-3 ml-1" />
      : <ArrowDown className="w-3 h-3 ml-1" />;
  };

  const applyDatePreset = (preset: string) => {
    setDatePreset(preset);
    const now = new Date();
    
    switch (preset) {
      case "this-week":
        setStartDate(format(startOfWeek(now), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "last-week":
        const lastWeekStart = startOfWeek(subWeeks(now, 1));
        const lastWeekEnd = endOfWeek(subWeeks(now, 1));
        setStartDate(format(lastWeekStart, "yyyy-MM-dd"));
        setEndDate(format(lastWeekEnd, "yyyy-MM-dd"));
        break;
      case "this-month":
        setStartDate(format(startOfMonth(now), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "last-month":
        const lastMonthStart = startOfMonth(subMonths(now, 1));
        const lastMonthEnd = endOfMonth(subMonths(now, 1));
        setStartDate(format(lastMonthStart, "yyyy-MM-dd"));
        setEndDate(format(lastMonthEnd, "yyyy-MM-dd"));
        break;
      case "last-30":
        setStartDate(format(subDays(now, 30), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "last-90":
        setStartDate(format(subDays(now, 90), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "last-year":
        setStartDate(format(subMonths(now, 12), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "this-year":
        setStartDate(format(startOfYear(now), "yyyy-MM-dd"));
        setEndDate(format(now, "yyyy-MM-dd"));
        break;
      case "all":
      default:
        setStartDate("");
        setEndDate("");
        break;
    }
  };

  const motionMuseumCategoryIds = useMemo(() => {
    const ids = new Set<number>();
    for (const c of categories ?? []) {
      const norm = c.name.toLowerCase().replace(/[\s'\-_]+/g, "");
      if (norm === "motionmuseum") ids.add(c.id);
    }
    return ids;
  }, [categories]);

  const isMotionMuseum = (t: Transaction) =>
    t.categoryId != null && motionMuseumCategoryIds.has(t.categoryId);

  const lineOfCreditCategoryIds = useMemo(() => {
    const ids = new Set<number>();
    for (const c of categories ?? []) {
      const norm = c.name.toLowerCase().replace(/[\s'\-_]+/g, "");
      if (norm === "lineofcredit" || norm === "loc") ids.add(c.id);
    }
    return ids;
  }, [categories]);

  const isLineOfCreditInflow = (t: Transaction) =>
    t.categoryId != null &&
    lineOfCreditCategoryIds.has(t.categoryId) &&
    Number(t.amount) >= 0;

  const isLineOfCreditOutflow = (t: Transaction) =>
    t.categoryId != null &&
    lineOfCreditCategoryIds.has(t.categoryId) &&
    Number(t.amount) < 0;

  const filteredTransactions = useMemo(() => {
    if (!transactions) return [];
    
    return transactions.filter((t) => {
      // Compare dates as strings (YYYY-MM-DD) to avoid timezone issues
      const tDateStr = format(new Date(t.date), "yyyy-MM-dd");
      if (startDate && tDateStr < startDate) return false;
      if (endDate && tDateStr > endDate) return false;
      // Exclude transactions categorized as "internal" or "owners loan"
      const categoryName = categories?.find(c => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName === "internal" || categoryName === "owners loan" || categoryName === "motion museum") return false;
      // Exclude inflows (positive amounts) from the line of credit category
      if (isLineOfCreditInflow(t)) return false;
      // Filter by subsidiary
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return false;
      return true;
    });
  }, [transactions, startDate, endDate, categories, subsidiaryFilter, lineOfCreditCategoryIds]);

  const weeklyData = useMemo(() => {
    if (!filteredTransactions) return { weekly: [], categoryBreakdown: [], incomeBreakdown: [], totalOutflow: 0, totalInflow: 0, transactionCount: 0, netFlow: 0, trailing4WeeksInflow: 0, trailing4WeeksOutflow: 0, trailing4WeeksNet: 0, trailing4WeeksAvgInflow: 0, trailing4WeeksAvgOutflow: 0, trailing4WeeksAvgDailyInflow: 0, trailing4WeeksAvgDailyOutflow: 0 };

    // Group by week - separating inflows and outflows
    const weekMap = new Map<string, { inflow: number; outflow: number; count: number; date: Date; inflowTxns: Transaction[]; outflowTxns: Transaction[] }>();

    filteredTransactions.forEach((t) => {
      const weekStart = startOfWeek(new Date(t.date));
      const weekLabel = format(weekStart, "MMM dd");
      
      if (!weekMap.has(weekLabel)) {
        weekMap.set(weekLabel, { inflow: 0, outflow: 0, count: 0, date: weekStart, inflowTxns: [], outflowTxns: [] });
      }
      
      const week = weekMap.get(weekLabel)!;
      const amount = Number(t.amount);
      // Determine inflow/outflow based on amount sign: positive = inflow, negative = outflow
      const isInflow = amount >= 0;
      
      if (isInflow) {
        week.inflow += Math.abs(amount);
        week.inflowTxns.push(t);
      } else {
        week.outflow += Math.abs(amount);
        week.outflowTxns.push(t);
      }
      week.count += 1;
    });

    const weekly = Array.from(weekMap.values())
      .sort((a, b) => a.date.getTime() - b.date.getTime())
      .map(w => ({
        week: format(w.date, "MMM dd"),
        inflow: parseFloat(w.inflow.toFixed(2)),
        outflow: parseFloat(w.outflow.toFixed(2)),
        count: w.count,
        inflowTxns: w.inflowTxns,
        outflowTxns: w.outflowTxns,
      }));

    // Categories to exclude from analytics
    const excludedCategories = ["internal", "owners loan", "motion museum"];
    
    // Category breakdown (only outflows - exclude positive/inflow amounts)
    const categoryMap = new Map<string, { value: number; txns: Transaction[] }>();
    filteredTransactions.forEach((t) => {
      const amount = Number(t.amount);
      // Only include outflows: amount is negative
      if (amount < 0) {
        const category = categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized";
        // Skip excluded categories
        if (excludedCategories.includes(category.toLowerCase())) return;
        if (!categoryMap.has(category)) {
          categoryMap.set(category, { value: 0, txns: [] });
        }
        const entry = categoryMap.get(category)!;
        entry.value += Math.abs(amount);
        entry.txns.push(t);
      }
    });

    const categoryBreakdown = Array.from(categoryMap.entries())
      .map(([name, data]) => ({
        name,
        value: parseFloat(data.value.toFixed(2)),
        txns: data.txns,
      }))
      .sort((a, b) => b.value - a.value);

    // Income category breakdown (only inflows - positive amounts)
    const incomeCategoryMap = new Map<string, { value: number; txns: Transaction[] }>();
    filteredTransactions.forEach((t) => {
      const amount = Number(t.amount);
      // Only include inflows: amount is positive
      if (amount >= 0) {
        const category = categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized";
        // Skip excluded categories
        if (excludedCategories.includes(category.toLowerCase())) return;
        if (!incomeCategoryMap.has(category)) {
          incomeCategoryMap.set(category, { value: 0, txns: [] });
        }
        const entry = incomeCategoryMap.get(category)!;
        entry.value += Math.abs(amount);
        entry.txns.push(t);
      }
    });

    const incomeBreakdown = Array.from(incomeCategoryMap.entries())
      .map(([name, data]) => ({
        name,
        value: parseFloat(data.value.toFixed(2)),
        txns: data.txns,
      }))
      .sort((a, b) => b.value - a.value);

    // Combined category breakdown with both income and spending
    const allCategories = new Set([...Array.from(categoryMap.keys()), ...Array.from(incomeCategoryMap.keys())]);
    const allCombined = Array.from(allCategories).map(name => ({
      name,
      income: parseFloat((incomeCategoryMap.get(name)?.value || 0).toFixed(2)),
      spending: parseFloat((categoryMap.get(name)?.value || 0).toFixed(2)),
      incomeTxns: incomeCategoryMap.get(name)?.txns || [],
      spendingTxns: categoryMap.get(name)?.txns || [],
      incomeBreakdown: undefined as undefined | Array<{ category: string; total: number; count: number }>,
      spendingBreakdown: undefined as undefined | Array<{ category: string; total: number; count: number }>,
    }))
    .sort((a, b) => (b.income + b.spending) - (a.income + a.spending));

    const visible = allCombined
      .filter(item => item.income > 5000 || item.spending > 5000)
      .slice(0, 10);
    const visibleNames = new Set(visible.map(v => v.name));
    const rest = allCombined.filter(item => !visibleNames.has(item.name));

    let otherIncome = 0;
    let otherSpending = 0;
    const otherIncomeTxns: Transaction[] = [];
    const otherSpendingTxns: Transaction[] = [];
    const otherIncomeBreakdown: Array<{ category: string; total: number; count: number }> = [];
    const otherSpendingBreakdown: Array<{ category: string; total: number; count: number }> = [];
    for (const r of rest) {
      if (r.income > 0) {
        otherIncome += r.income;
        otherIncomeTxns.push(...r.incomeTxns);
        otherIncomeBreakdown.push({ category: r.name, total: r.income, count: r.incomeTxns.length });
      }
      if (r.spending > 0) {
        otherSpending += r.spending;
        otherSpendingTxns.push(...r.spendingTxns);
        otherSpendingBreakdown.push({ category: r.name, total: r.spending, count: r.spendingTxns.length });
      }
    }
    otherIncomeBreakdown.sort((a, b) => b.total - a.total);
    otherSpendingBreakdown.sort((a, b) => b.total - a.total);

    const combinedCategoryBreakdown: Array<typeof allCombined[number]> = [...visible];
    if (otherIncome > 0) {
      combinedCategoryBreakdown.push({
        name: "Other Inflows",
        income: parseFloat(otherIncome.toFixed(2)),
        spending: 0,
        incomeTxns: otherIncomeTxns,
        spendingTxns: [],
        incomeBreakdown: otherIncomeBreakdown,
        spendingBreakdown: undefined,
      });
    }
    if (otherSpending > 0) {
      combinedCategoryBreakdown.push({
        name: "Other Expenses",
        income: 0,
        spending: parseFloat(otherSpending.toFixed(2)),
        incomeTxns: [],
        spendingTxns: otherSpendingTxns,
        incomeBreakdown: undefined,
        spendingBreakdown: otherSpendingBreakdown,
      });
    }

    // Calculate totals based on amount sign: positive = inflow, negative = outflow
    const totalOutflow = filteredTransactions.reduce((sum, t) => {
      const amount = Number(t.amount);
      return amount < 0 ? sum + Math.abs(amount) : sum;
    }, 0);
    const totalInflow = filteredTransactions.reduce((sum, t) => {
      const amount = Number(t.amount);
      return amount >= 0 ? sum + Math.abs(amount) : sum;
    }, 0);
    const netFlow = totalInflow - totalOutflow;

    // Calculate trailing 4 weeks (always relative to today, ignores date filter).
    // Use calendar-day boundaries (compared as YYYY-MM-DD strings, inclusive on
    // both ends) so a matching 4-week date range in the Period Summary lines up.
    const trailing4WeeksStart = format(subWeeks(new Date(), 4), "yyyy-MM-dd");
    const trailing4WeeksEnd = format(new Date(), "yyyy-MM-dd");
    const trailing4WeeksTransactions = (transactions || []).filter(t => {
      const tDateStr = format(new Date(t.date), "yyyy-MM-dd");
      if (tDateStr < trailing4WeeksStart || tDateStr > trailing4WeeksEnd) return false;
      const categoryName = categories?.find(c => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName === "internal" || categoryName === "owners loan" || categoryName === "motion museum") return false;
      if (isLineOfCreditInflow(t)) return false;
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return false;
      return true;
    });
    
    const trailing4WeeksOutflow = trailing4WeeksTransactions.reduce((sum, t) => {
      const amount = Number(t.amount);
      return amount < 0 ? sum + Math.abs(amount) : sum;
    }, 0);
    const trailing4WeeksInflow = trailing4WeeksTransactions.reduce((sum, t) => {
      const amount = Number(t.amount);
      return amount >= 0 ? sum + Math.abs(amount) : sum;
    }, 0);
    const trailing4WeeksNet = trailing4WeeksInflow - trailing4WeeksOutflow;

    return { 
      weekly, 
      categoryBreakdown,
      incomeBreakdown,
      combinedCategoryBreakdown,
      totalOutflow: parseFloat(totalOutflow.toFixed(2)),
      totalInflow: parseFloat(totalInflow.toFixed(2)),
      netFlow: parseFloat(netFlow.toFixed(2)),
      transactionCount: filteredTransactions.length,
      trailing4WeeksInflow: parseFloat(trailing4WeeksInflow.toFixed(2)),
      trailing4WeeksOutflow: parseFloat(trailing4WeeksOutflow.toFixed(2)),
      trailing4WeeksNet: parseFloat(trailing4WeeksNet.toFixed(2)),
      trailing4WeeksAvgInflow: parseFloat((trailing4WeeksInflow / 4).toFixed(2)),
      trailing4WeeksAvgOutflow: parseFloat((trailing4WeeksOutflow / 4).toFixed(2)),
      trailing4WeeksAvgDailyInflow: parseFloat((trailing4WeeksInflow / 28).toFixed(2)),
      trailing4WeeksAvgDailyOutflow: parseFloat((trailing4WeeksOutflow / 28).toFixed(2)),
    };
  }, [filteredTransactions, categories, transactions, subsidiaryFilter]);

  const allTimeMonthlyData = useMemo(() => {
    const excludedCategories = ["internal", "owners loan", "motion museum"];
    const monthMap = new Map<string, { inflow: number; outflow: number; inflowTxns: Transaction[]; outflowTxns: Transaction[] }>();

    (transactions ?? []).forEach((t) => {
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return;
      const categoryName = categories?.find(c => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName && excludedCategories.includes(categoryName)) return;
      if (isLineOfCreditInflow(t)) return;

      const d = new Date(t.date);
      // Build month key in UTC so timestamps near month boundaries don't shift months
      // when the user's local timezone differs from UTC.
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      if (!monthMap.has(key)) {
        monthMap.set(key, { inflow: 0, outflow: 0, inflowTxns: [], outflowTxns: [] });
      }
      const entry = monthMap.get(key)!;
      const amount = Number(t.amount);
      if (amount >= 0) {
        entry.inflow += amount;
        entry.inflowTxns.push(t);
      } else {
        entry.outflow += Math.abs(amount);
        entry.outflowTxns.push(t);
      }
    });

    // Combine transaction months + user-entered balance months so saved
    // balances are always visible, even outside the transaction date range
    // (or when there are no transactions at all).
    const allKeys = new Set<string>([...monthMap.keys(), ...balancesByMonth.keys()]);
    if (allKeys.size === 0) return [];

    const sortedKeys = Array.from(allKeys).sort();
    const [firstYear, firstMonthNum] = sortedKeys[0].split("-").map(Number);
    const [lastYear, lastMonthNum] = sortedKeys[sortedKeys.length - 1].split("-").map(Number);

    const filled: MonthlyCashPoint[] = [];
    let y = firstYear;
    let m = firstMonthNum; // 1-12
    while (y < lastYear || (y === lastYear && m <= lastMonthNum)) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      const entry = monthMap.get(key);
      const balance = balancesByMonth.get(key);
      const labelDate = new Date(Date.UTC(y, m - 1, 1));
      filled.push({
        month: labelDate.toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
        monthKey: key,
        inflow: entry ? parseFloat(entry.inflow.toFixed(2)) : 0,
        outflow: entry ? parseFloat(entry.outflow.toFixed(2)) : 0,
        cashBalance: balance ? parseFloat(Number(balance.amount).toFixed(2)) : null,
        inflowTxns: entry ? entry.inflowTxns : [],
        outflowTxns: entry ? entry.outflowTxns : [],
      });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }

    return filled;
  }, [transactions, categories, balancesByMonth, subsidiaryFilter]);

  // Years present in the transaction history, plus the two selected years, so the
  // dropdowns always offer valid options even before any data is loaded.
  const yoyAvailableYears = useMemo(() => {
    const years = new Set<number>([yoyCurrentYear, yoyPriorYear]);
    (transactions ?? []).forEach((t) => {
      years.add(new Date(t.date).getUTCFullYear());
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [transactions, yoyCurrentYear, yoyPriorYear]);

  // Year-over-year YTD comparison: sum inflows and outflows from January 1
  // through the end of the selected "through" month, for both the current and
  // prior selected years. Uses the same category exclusions as the All-Time
  // chart so the two views stay consistent.
  const yoyComparisonData = useMemo(() => {
    const excludedCategories = ["internal", "owners loan", "motion museum"];
    const blank = () => ({ inflow: 0, outflow: 0, inflowTxns: [] as Transaction[], outflowTxns: [] as Transaction[] });
    const perYear = new Map<number, ReturnType<typeof blank>>([
      [yoyPriorYear, blank()],
      [yoyCurrentYear, blank()],
    ]);

    (transactions ?? []).forEach((t) => {
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return;
      const d = new Date(t.date);
      const year = d.getUTCFullYear();
      const bucket = perYear.get(year);
      if (!bucket) return;
      // YTD window: January through the selected month (inclusive).
      if (d.getUTCMonth() + 1 > yoyThroughMonth) return;
      const categoryName = categories?.find((c) => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName && excludedCategories.includes(categoryName)) return;
      if (isLineOfCreditInflow(t)) return;
      const amount = Number(t.amount);
      if (amount >= 0) {
        bucket.inflow += amount;
        bucket.inflowTxns.push(t);
      } else {
        bucket.outflow += Math.abs(amount);
        bucket.outflowTxns.push(t);
      }
    });

    const prior = perYear.get(yoyPriorYear)!;
    const curr = perYear.get(yoyCurrentYear)!;
    const round = (v: number) => parseFloat(v.toFixed(2));
    return [
      {
        name: "Inflows",
        priorValue: round(prior.inflow),
        currValue: round(curr.inflow),
        priorTxns: prior.inflowTxns,
        currTxns: curr.inflowTxns,
      },
      {
        name: "Outflows",
        priorValue: round(prior.outflow),
        currValue: round(curr.outflow),
        priorTxns: prior.outflowTxns,
        currTxns: curr.outflowTxns,
      },
    ];
  }, [transactions, categories, yoyThroughMonth, yoyCurrentYear, yoyPriorYear, subsidiaryFilter]);

  const locMonthlyData = useMemo(() => {
    if (!transactions || transactions.length === 0) return [];

    const monthMap = new Map<string, { proceeds: number; paydowns: number; date: Date; proceedsTxns: Transaction[]; paydownTxns: Transaction[] }>();
    transactions.forEach((t) => {
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return;
      const inflow = isLineOfCreditInflow(t);
      const outflow = isLineOfCreditOutflow(t);
      if (!inflow && !outflow) return;
      const monthStart = startOfMonth(new Date(t.date));
      const key = format(monthStart, "yyyy-MM");
      if (!monthMap.has(key)) {
        monthMap.set(key, { proceeds: 0, paydowns: 0, date: monthStart, proceedsTxns: [], paydownTxns: [] });
      }
      const entry = monthMap.get(key)!;
      if (inflow) {
        entry.proceeds += Number(t.amount);
        entry.proceedsTxns.push(t);
      } else {
        entry.paydowns += Math.abs(Number(t.amount));
        entry.paydownTxns.push(t);
      }
    });

    if (monthMap.size === 0) return [];

    const sortedEntries = Array.from(monthMap.values()).sort((a, b) => a.date.getTime() - b.date.getTime());
    const firstMonth = startOfMonth(sortedEntries[0].date);
    const lastMonth = startOfMonth(sortedEntries[sortedEntries.length - 1].date);

    const filled: Array<{ month: string; proceeds: number; paydowns: number; proceedsTxns: Transaction[]; paydownTxns: Transaction[]; date: Date }> = [];
    const cursor = new Date(firstMonth);
    while (cursor <= lastMonth) {
      const key = format(cursor, "yyyy-MM");
      const entry = monthMap.get(key);
      filled.push({
        month: format(cursor, "MMM yyyy"),
        proceeds: entry ? parseFloat(entry.proceeds.toFixed(2)) : 0,
        paydowns: entry ? parseFloat(entry.paydowns.toFixed(2)) : 0,
        proceedsTxns: entry ? entry.proceedsTxns : [],
        paydownTxns: entry ? entry.paydownTxns : [],
        date: new Date(cursor),
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    return filled;
  }, [transactions, lineOfCreditCategoryIds, subsidiaryFilter]);

  const locTotalProceeds = useMemo(
    () => locMonthlyData.reduce((sum, m) => sum + m.proceeds, 0),
    [locMonthlyData],
  );

  const locTotalPaydowns = useMemo(
    () => locMonthlyData.reduce((sum, m) => sum + m.paydowns, 0),
    [locMonthlyData],
  );

  const motionMuseumMonthlyData = useMemo(() => {
    if (!transactions || transactions.length === 0) return [];

    const monthMap = new Map<string, { inflow: number; outflow: number; date: Date; inflowTxns: Transaction[]; outflowTxns: Transaction[] }>();
    transactions.forEach((t) => {
      if (!isMotionMuseum(t)) return;
      if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) return;
      const monthStart = startOfMonth(new Date(t.date));
      const key = format(monthStart, "yyyy-MM");
      if (!monthMap.has(key)) {
        monthMap.set(key, { inflow: 0, outflow: 0, date: monthStart, inflowTxns: [], outflowTxns: [] });
      }
      const entry = monthMap.get(key)!;
      const amount = Number(t.amount);
      if (amount >= 0) {
        entry.inflow += amount;
        entry.inflowTxns.push(t);
      } else {
        entry.outflow += Math.abs(amount);
        entry.outflowTxns.push(t);
      }
    });

    if (monthMap.size === 0) return [];

    const sortedEntries = Array.from(monthMap.values()).sort((a, b) => a.date.getTime() - b.date.getTime());
    const firstMonth = startOfMonth(sortedEntries[0].date);
    const lastMonth = startOfMonth(sortedEntries[sortedEntries.length - 1].date);

    const filled: Array<{ month: string; inflow: number; outflow: number; net: number; inflowTxns: Transaction[]; outflowTxns: Transaction[]; date: Date }> = [];
    const cursor = new Date(firstMonth);
    while (cursor <= lastMonth) {
      const key = format(cursor, "yyyy-MM");
      const entry = monthMap.get(key);
      const inflow = entry ? parseFloat(entry.inflow.toFixed(2)) : 0;
      const outflow = entry ? parseFloat(entry.outflow.toFixed(2)) : 0;
      filled.push({
        month: format(cursor, "MMM yyyy"),
        inflow,
        outflow,
        net: parseFloat((inflow - outflow).toFixed(2)),
        inflowTxns: entry ? entry.inflowTxns : [],
        outflowTxns: entry ? entry.outflowTxns : [],
        date: new Date(cursor),
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    return filled;
  }, [transactions, motionMuseumCategoryIds, subsidiaryFilter]);

  const cvpRows = useMemo(() => {
    const cashByCategory = new Map<number, number>();
    if (transactions) {
      for (const t of transactions) {
        const d = new Date(t.date);
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        if (key !== cvpMonth) continue;
        if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) continue;
        if (t.categoryId == null) continue;
        if (fvaExcludedCategoryIds.has(t.categoryId)) continue;
        if (isLineOfCreditInflow(t)) continue;
        const prev = cashByCategory.get(t.categoryId) ?? 0;
        cashByCategory.set(t.categoryId, prev + Math.abs(Number(t.amount)));
      }
    }
    const pnlByCategory = new Map<number, number>();
    allPnlEntries
      .filter((p) => p.month === cvpMonth)
      .forEach((p) => pnlByCategory.set(p.categoryId, Math.abs(Number(p.amount))));

    const ids = new Set<number>();
    (categories ?? []).forEach((c) => {
      if (!fvaExcludedCategoryIds.has(c.id)) ids.add(c.id);
    });
    for (const id of cashByCategory.keys()) ids.add(id);
    for (const id of pnlByCategory.keys()) ids.add(id);

    return Array.from(ids)
      .map((id) => {
        const cat = (categories ?? []).find((c) => c.id === id);
        const cash = cashByCategory.get(id) ?? 0;
        const pnl = pnlByCategory.get(id) ?? 0;
        return {
          categoryId: id,
          categoryName: cat?.name ?? "Uncategorized",
          cash: parseFloat(cash.toFixed(2)),
          pnl: parseFloat(pnl.toFixed(2)),
          variance: parseFloat((cash - pnl).toFixed(2)),
        };
      })
      .sort((a, b) => a.categoryName.localeCompare(b.categoryName));
  }, [transactions, categories, allPnlEntries, cvpMonth, fvaExcludedCategoryIds, lineOfCreditCategoryIds, subsidiaryFilter]);

  const cvpVisibleRows = useMemo(() => {
    const q = cvpSearch.trim().toLowerCase();
    if (q) return cvpRows.filter((r) => r.categoryName.toLowerCase().includes(q));
    return cvpRows.filter((r) => r.cash !== 0 || r.pnl !== 0);
  }, [cvpRows, cvpSearch]);

  const cvpYtdByCategory = useMemo(() => {
    const [selY] = cvpMonth.split("-").map(Number);
    const year = selY;
    const cashMap = new Map<number, number>();
    const pnlMap = new Map<number, number>();
    if (transactions) {
      for (const t of transactions) {
        const d = new Date(t.date);
        if (d.getUTCFullYear() !== year) continue;
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        if (key > cvpMonth) continue;
        if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) continue;
        if (t.categoryId == null) continue;
        if (fvaExcludedCategoryIds.has(t.categoryId)) continue;
        if (isLineOfCreditInflow(t)) continue;
        cashMap.set(t.categoryId, (cashMap.get(t.categoryId) ?? 0) + Math.abs(Number(t.amount)));
      }
    }
    allPnlEntries.forEach((p) => {
      const [py] = p.month.split("-").map(Number);
      if (py !== year) return;
      if (p.month > cvpMonth) return;
      if (fvaExcludedCategoryIds.has(p.categoryId)) return;
      pnlMap.set(p.categoryId, (pnlMap.get(p.categoryId) ?? 0) + Math.abs(Number(p.amount)));
    });
    return { cashMap, pnlMap, year };
  }, [transactions, allPnlEntries, cvpMonth, fvaExcludedCategoryIds, lineOfCreditCategoryIds, subsidiaryFilter]);

  const CVP_YTD_VARIANCE_THRESHOLD = 100_000;

  const cvpChartData = useMemo(() => {
    const ytdVarFor = (id: number) =>
      (cvpYtdByCategory.cashMap.get(id) ?? 0) - (cvpYtdByCategory.pnlMap.get(id) ?? 0);

    // A category gets its own bar only if its |YTD variance| >= $100k.
    // Everything else is bucketed into Other Revenue / Other Expense by income/expense type.
    const ranked = [...cvpVisibleRows].sort(
      (a, b) => Math.abs(ytdVarFor(b.categoryId)) - Math.abs(ytdVarFor(a.categoryId)),
    );

    const visible: typeof ranked = [];
    const rest: typeof ranked = [];
    for (const r of ranked) {
      if (Math.abs(ytdVarFor(r.categoryId)) >= CVP_YTD_VARIANCE_THRESHOLD) {
        visible.push(r);
      } else {
        rest.push(r);
      }
    }

    const otherRevenue = { categoryId: -1001, categoryName: "Other Revenue", cash: 0, pnl: 0, variance: 0 };
    const otherExpense = { categoryId: -1002, categoryName: "Other Expense", cash: 0, pnl: 0, variance: 0 };

    let hasRevenue = false;
    let hasExpense = false;
    for (const r of rest) {
      if (fvaCategoryIsIncome.get(r.categoryId)) hasRevenue = true;
      else hasExpense = true;
    }

    for (const r of rest) {
      const bucket = fvaCategoryIsIncome.get(r.categoryId) ? otherRevenue : otherExpense;
      bucket.cash += r.cash;
      bucket.pnl += r.pnl;
    }
    otherRevenue.cash = parseFloat(otherRevenue.cash.toFixed(2));
    otherRevenue.pnl = parseFloat(otherRevenue.pnl.toFixed(2));
    otherRevenue.variance = parseFloat((otherRevenue.cash - otherRevenue.pnl).toFixed(2));
    otherExpense.cash = parseFloat(otherExpense.cash.toFixed(2));
    otherExpense.pnl = parseFloat(otherExpense.pnl.toFixed(2));
    otherExpense.variance = parseFloat((otherExpense.cash - otherExpense.pnl).toFixed(2));

    const extras = [];
    if (hasRevenue && (otherRevenue.cash !== 0 || otherRevenue.pnl !== 0)) extras.push(otherRevenue);
    if (hasExpense && (otherExpense.cash !== 0 || otherExpense.pnl !== 0)) extras.push(otherExpense);
    return [...visible, ...extras];
  }, [cvpVisibleRows, fvaCategoryIsIncome, cvpYtdByCategory]);

  // Totals are NET (inflow − outflow). Cash is signed by the actual transaction
  // amount (same rule as the Period Summary card) so refunds/credits reduce the
  // right side of the ledger. P&L is signed by category type because PnlEntry
  // rows are stored as positive magnitudes.
  const cvpTotals = useMemo(() => {
    let cash = 0;
    if (transactions) {
      for (const t of transactions) {
        const d = new Date(t.date);
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        if (key !== cvpMonth) continue;
        if (!matchesSubsidiaryFilter(t.subsidiaryId, subsidiaryFilter)) continue;
        if (t.categoryId == null) continue;
        if (fvaExcludedCategoryIds.has(t.categoryId)) continue;
        if (isLineOfCreditInflow(t)) continue;
        cash += Number(t.amount);
      }
    }
    let pnl = 0;
    for (const r of cvpVisibleRows) {
      const sign = fvaCategoryIsIncome.get(r.categoryId) ? 1 : -1;
      pnl += sign * r.pnl;
    }
    return { cash, pnl, variance: cash - pnl };
  }, [transactions, cvpMonth, cvpVisibleRows, fvaCategoryIsIncome, fvaExcludedCategoryIds, lineOfCreditCategoryIds, subsidiaryFilter]);

  const shiftCvpMonth = (delta: number) => {
    const [y, m] = cvpMonth.split("-").map(Number);
    const d = new Date(Date.UTC(y, (m ?? 1) - 1 + delta, 1));
    setCvpMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  };

  const cvpYtdForCategory = (categoryId: number) => {
    // Rollup buckets aggregate every non-top category's YTD by income/expense classification.
    if (categoryId === -1001 || categoryId === -1002) {
      const wantIncome = categoryId === -1001;
      const topIds = new Set(cvpChartData.filter((r) => r.categoryId >= 0).map((r) => r.categoryId));
      let cash = 0;
      let pnl = 0;
      const ids = new Set<number>([
        ...cvpYtdByCategory.cashMap.keys(),
        ...cvpYtdByCategory.pnlMap.keys(),
      ]);
      ids.forEach((id) => {
        if (topIds.has(id)) return;
        if ((fvaCategoryIsIncome.get(id) ?? false) !== wantIncome) return;
        cash += cvpYtdByCategory.cashMap.get(id) ?? 0;
        pnl += cvpYtdByCategory.pnlMap.get(id) ?? 0;
      });
      return { cash, pnl, variance: cash - pnl };
    }
    const cash = cvpYtdByCategory.cashMap.get(categoryId) ?? 0;
    const pnl = cvpYtdByCategory.pnlMap.get(categoryId) ?? 0;
    return { cash, pnl, variance: cash - pnl };
  };

  const cvpYtdTotals = useMemo(() => {
    // Cash uses actual transaction sign (matches Period Summary). P&L uses
    // category-type sign because P&L entries are stored as magnitudes.
    const cash = computeCvpYtdNetCash(transactions ?? [], cvpMonth, {
      subsidiaryFilter,
      excludedCategoryIds: fvaExcludedCategoryIds,
      isExcludedTxn: (t) => isLineOfCreditInflow(t as Transaction),
    });
    let pnl = 0;
    cvpYtdByCategory.pnlMap.forEach((v, id) => {
      const sign = fvaCategoryIsIncome.get(id) ? 1 : -1;
      pnl += sign * v;
    });
    return { cash, pnl, variance: cash - pnl, year: cvpYtdByCategory.year };
  }, [transactions, cvpMonth, cvpYtdByCategory, fvaCategoryIsIncome, fvaExcludedCategoryIds, lineOfCreditCategoryIds, subsidiaryFilter]);

  // Month-over-month Cash vs P&L variance: for every month that has P&L
  // entries or cash activity, compute inflow/outflow/net variance
  // (Cash − P&L) using the same exclusion rules as the CVP card.
  const cvpMonthlyVariance = useMemo(() => {
    const { cashIn, cashOut } = computeMonthlyCashFlows(transactions ?? [], {
      subsidiaryFilter,
      excludedCategoryIds: fvaExcludedCategoryIds,
      isExcludedTxn: (t) => isLineOfCreditInflow(t as Transaction),
    });
    const pnlIn = new Map<string, number>();
    const pnlOut = new Map<string, number>();
    for (const p of allPnlEntries) {
      if (fvaExcludedCategoryIds.has(p.categoryId)) continue;
      const v = Math.abs(Number(p.amount));
      if (fvaCategoryIsIncome.get(p.categoryId)) pnlIn.set(p.month, (pnlIn.get(p.month) ?? 0) + v);
      else pnlOut.set(p.month, (pnlOut.get(p.month) ?? 0) + v);
    }
    // Only show months where BOTH sides have something — future P&L
    // forecast months with no cash yet would just show giant noise.
    // Also cap at the month selected on the category card so both
    // reports cover the same date range.
    const months = Array.from(new Set([...pnlIn.keys(), ...pnlOut.keys()]))
      .filter((m) => m <= cvpMonth)
      .filter((m) => (cashIn.get(m) ?? 0) !== 0 || (cashOut.get(m) ?? 0) !== 0)
      .sort();
    return months.map((m) => {
      const ci = cashIn.get(m) ?? 0;
      const co = cashOut.get(m) ?? 0;
      const pi = pnlIn.get(m) ?? 0;
      const po = pnlOut.get(m) ?? 0;
      const [y, mo] = m.split("-").map(Number);
      return {
        month: m,
        label: format(new Date(y, (mo ?? 1) - 1, 1), "MMM yyyy"),
        cashIn: parseFloat(ci.toFixed(2)),
        cashOut: parseFloat(co.toFixed(2)),
        pnlIn: parseFloat(pi.toFixed(2)),
        pnlOut: parseFloat(po.toFixed(2)),
        cashNet: parseFloat((ci - co).toFixed(2)),
        pnlNet: parseFloat((pi - po).toFixed(2)),
        inflowVariance: parseFloat((ci - pi).toFixed(2)),
        outflowVariance: parseFloat((co - po).toFixed(2)),
        netVariance: parseFloat((ci - co - (pi - po)).toFixed(2)),
      };
    });
  }, [transactions, allPnlEntries, cvpMonth, fvaExcludedCategoryIds, fvaCategoryIsIncome, lineOfCreditCategoryIds, subsidiaryFilter]);

  type CvpRollupDetailRow = {
    categoryId: number;
    categoryName: string;
    monthCash: number;
    monthPnl: number;
    ytdCash: number;
    ytdPnl: number;
  };

  const cvpRollupDetail = (rollupCategoryId: number): CvpRollupDetailRow[] => {
    if (rollupCategoryId !== -1001 && rollupCategoryId !== -1002) return [];
    const wantIncome = rollupCategoryId === -1001;
    const topIds = new Set(cvpChartData.filter((r) => r.categoryId >= 0).map((r) => r.categoryId));
    const monthCash = new Map<number, number>();
    const monthPnl = new Map<number, number>();
    for (const r of cvpRows) {
      if (topIds.has(r.categoryId)) continue;
      if ((fvaCategoryIsIncome.get(r.categoryId) ?? false) !== wantIncome) continue;
      monthCash.set(r.categoryId, r.cash);
      monthPnl.set(r.categoryId, r.pnl);
    }
    const ids = new Set<number>([
      ...monthCash.keys(),
      ...monthPnl.keys(),
      ...cvpYtdByCategory.cashMap.keys(),
      ...cvpYtdByCategory.pnlMap.keys(),
    ]);
    const out: CvpRollupDetailRow[] = [];
    ids.forEach((id) => {
      if (topIds.has(id)) return;
      if ((fvaCategoryIsIncome.get(id) ?? false) !== wantIncome) return;
      const yc = cvpYtdByCategory.cashMap.get(id) ?? 0;
      const yp = cvpYtdByCategory.pnlMap.get(id) ?? 0;
      const mc = monthCash.get(id) ?? 0;
      const mp = monthPnl.get(id) ?? 0;
      if (yc === 0 && yp === 0 && mc === 0 && mp === 0) return;
      out.push({
        categoryId: id,
        categoryName: categories?.find((c) => c.id === id)?.name ?? "Uncategorized",
        monthCash: parseFloat(mc.toFixed(2)),
        monthPnl: parseFloat(mp.toFixed(2)),
        ytdCash: parseFloat(yc.toFixed(2)),
        ytdPnl: parseFloat(yp.toFixed(2)),
      });
    });
    return out.sort((a, b) => Math.max(b.ytdCash, b.ytdPnl) - Math.max(a.ytdCash, a.ytdPnl));
  };

  const downloadCvpRollupCsv = (rollupCategoryId: number) => {
    const rows = cvpRollupDetail(rollupCategoryId);
    if (rows.length === 0) return;
    const label = rollupCategoryId === -1001 ? "Other Revenue" : "Other Expense";
    const escape = (v: string | number) => {
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ["Category", `${cvpMonthLabel} Cash`, `${cvpMonthLabel} P&L`, `YTD ${cvpYtdByCategory.year} Cash`, `YTD ${cvpYtdByCategory.year} P&L`];
    const lines = [header.map(escape).join(",")];
    for (const r of rows) {
      lines.push([r.categoryName, r.monthCash.toFixed(2), r.monthPnl.toFixed(2), r.ytdCash.toFixed(2), r.ytdPnl.toFixed(2)].map(escape).join(","));
    }
    const totalMonthCash = rows.reduce((s, r) => s + r.monthCash, 0);
    const totalMonthPnl = rows.reduce((s, r) => s + r.monthPnl, 0);
    const totalYtdCash = rows.reduce((s, r) => s + r.ytdCash, 0);
    const totalYtdPnl = rows.reduce((s, r) => s + r.ytdPnl, 0);
    lines.push(["TOTAL", totalMonthCash.toFixed(2), totalMonthPnl.toFixed(2), totalYtdCash.toFixed(2), totalYtdPnl.toFixed(2)].map(escape).join(","));
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${label.replace(/\s+/g, "-").toLowerCase()}-${cvpMonth}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Favorable / unfavorable depends on whether a category is income or expense:
  //   Income  (e.g. Subscription Revenue) → cash > P&L is favorable (collected more than booked)
  //   Expense (e.g. Production COGS)      → cash > P&L is unfavorable (spent more than booked)
  // Rollups: -1001 = Other Revenue (income), -1002 = Other Expense (expense).
  const cvpIsFavorable = (categoryId: number, variance: number): "favorable" | "unfavorable" | "neutral" => {
    if (variance === 0) return "neutral";
    let isIncome: boolean;
    if (categoryId === -1001) isIncome = true;
    else if (categoryId === -1002) isIncome = false;
    else isIncome = fvaCategoryIsIncome.get(categoryId) ?? false;
    const favorable = isIncome ? variance > 0 : variance < 0;
    return favorable ? "favorable" : "unfavorable";
  };
  const cvpVarianceClass = (categoryId: number, variance: number) => {
    const v = cvpIsFavorable(categoryId, variance);
    if (v === "neutral") return "text-muted-foreground";
    return v === "favorable" ? "text-emerald-600 dark:text-emerald-400" : "text-destructive";
  };
  const cvpVarianceFill = (categoryId: number, variance: number) => {
    const v = cvpIsFavorable(categoryId, variance);
    if (v === "neutral") return "hsl(var(--muted-foreground))";
    return v === "favorable" ? "hsl(142, 71%, 45%)" : "hsl(var(--destructive))";
  };

  const CvpChartTooltip = ({ active, payload, label }: { active?: boolean; payload?: Array<{ payload: { categoryId: number; categoryName: string; ytdPnl: number; ytdCash: number; ytdVariance: number } }>; label?: string }) => {
    if (!active || !payload || payload.length === 0) return null;
    const row = payload[0].payload;
    const isOther = row.categoryId === -1001 || row.categoryId === -1002;
    const detail = isOther ? cvpRollupDetail(row.categoryId) : [];
    const fmt = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
    return (
      <div className="rounded-md border bg-card p-3 text-xs shadow-md max-w-[460px]">
        <div className="font-semibold text-foreground mb-1">{label}</div>
        <div className="flex justify-between gap-4 text-muted-foreground">
          <span>YTD Cash</span>
          <span className="text-foreground">{fmt(row.ytdCash)}</span>
        </div>
        <div className="flex justify-between gap-4 text-muted-foreground">
          <span>YTD P&L</span>
          <span className="text-foreground">{fmt(row.ytdPnl)}</span>
        </div>
        <div className="flex justify-between gap-4 mt-1 pt-1 border-t font-medium">
          <span className="text-muted-foreground">YTD Variance (Cash − P&L)</span>
          <span className={cvpVarianceClass(row.categoryId, row.ytdVariance)}>{fmt(row.ytdVariance)}</span>
        </div>
        {isOther && detail.length > 0 && (
          <div className="mt-2 pt-2 border-t">
            <div className="font-medium text-foreground mb-1">Rolled-up categories (YTD)</div>
            <div className="max-h-[220px] overflow-auto">
              <table className="w-full">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="text-left font-normal pr-2">Category</th>
                    <th className="text-right font-normal pl-2">Cash</th>
                    <th className="text-right font-normal pl-2">P&L</th>
                    <th className="text-right font-normal pl-2">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.map((d) => {
                    const v = d.ytdCash - d.ytdPnl;
                    return (
                      <tr key={d.categoryId}>
                        <td className="pr-2 text-foreground">{d.categoryName}</td>
                        <td className="pl-2 text-right text-foreground">{fmt(d.ytdCash)}</td>
                        <td className="pl-2 text-right text-foreground">{fmt(d.ytdPnl)}</td>
                        <td className={`pl-2 text-right ${cvpVarianceClass(d.categoryId, v)}`}>{fmt(v)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-1 text-[10px] text-muted-foreground">Click the bar to download this detail as CSV.</div>
          </div>
        )}
      </div>
    );
  };

  const cvpChartDataWithYtd = useMemo(() => {
    return cvpChartData.map((r) => {
      const ytd = cvpYtdForCategory(r.categoryId);
      return {
        ...r,
        ytdPnl: parseFloat(ytd.pnl.toFixed(2)),
        ytdCash: parseFloat(ytd.cash.toFixed(2)),
        ytdVariance: parseFloat((ytd.cash - ytd.pnl).toFixed(2)),
      };
    });
  }, [cvpChartData, cvpYtdByCategory, fvaCategoryIsIncome]);

  const cvpMonthLabel = useMemo(() => {
    const [y, m] = cvpMonth.split("-").map(Number);
    return new Date(Date.UTC(y, (m ?? 1) - 1, 1)).toLocaleString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [cvpMonth]);

  const motionMuseumTotals = useMemo(() => {
    const inflow = motionMuseumMonthlyData.reduce((s, m) => s + m.inflow, 0);
    const outflow = motionMuseumMonthlyData.reduce((s, m) => s + m.outflow, 0);
    return { inflow, outflow, net: inflow - outflow };
  }, [motionMuseumMonthlyData]);

  const handleReset = () => {
    setStartDate("");
    setEndDate("");
    setDatePreset("all");
    setSubsidiaryFilter("all");
  };

  const renderMonthDot = (
    props: MonthDotProps,
    direction: "inflow" | "outflow",
    radius: number,
  ) => {
    const { cx, cy, payload, index } = props;
    const color = direction === "inflow" ? "hsl(142, 71%, 45%)" : "hsl(var(--destructive))";
    const txns = direction === "inflow" ? payload?.inflowTxns : payload?.outflowTxns;
    const hasTxns = !!txns && txns.length > 0;
    const key = `${direction}-dot-${index ?? "x"}-${radius}`;
    if (cx == null || cy == null) {
      return <g key={key} />;
    }
    return (
      <circle
        key={key}
        cx={cx}
        cy={cy}
        r={radius}
        fill={color}
        stroke={color}
        style={{ cursor: hasTxns ? "pointer" : "default" }}
        data-testid={`dot-${direction}-${index ?? 0}`}
        onClick={() => {
          if (!payload || !txns || txns.length === 0) return;
          setDrilldownTitle(`${direction === "inflow" ? "Inflows" : "Outflows"} - ${payload.month}`);
          setDrilldownTransactions(txns);
          setDrilldownOpen(true);
        }}
      />
    );
  };

  const handleCustomDateChange = (type: "start" | "end", value: string) => {
    setDatePreset("custom");
    if (type === "start") {
      setStartDate(value);
    } else {
      setEndDate(value);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4">
        <AlertCircle className="w-12 h-12 text-destructive" />
        <h2 className="text-xl font-semibold">Failed to load analytics</h2>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      
      <main className="flex-1 ml-64 p-8">
        <header className="mb-8">
          <h2 className="text-3xl font-bold tracking-tight text-foreground">Analytics</h2>
          <p className="text-muted-foreground mt-1">Monitor your weekly spending patterns and category breakdown.</p>
          
          <div className="mt-6 flex flex-col sm:flex-row gap-4 items-start sm:items-end flex-wrap">
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">Quick Filter</label>
              <Select value={datePreset} onValueChange={applyDatePreset}>
                <SelectTrigger className="w-[160px]" data-testid="select-date-preset">
                  <SelectValue placeholder="Select range..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Time</SelectItem>
                  <SelectItem value="this-week">This Week</SelectItem>
                  <SelectItem value="last-week">Last Week</SelectItem>
                  <SelectItem value="this-month">This Month</SelectItem>
                  <SelectItem value="last-month">Last Month</SelectItem>
                  <SelectItem value="last-30">Last 30 Days</SelectItem>
                  <SelectItem value="last-90">Last 90 Days</SelectItem>
                  <SelectItem value="this-year">This Year</SelectItem>
                  <SelectItem value="last-year">Last Year</SelectItem>
                  <SelectItem value="custom">Custom Range</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">Subsidiary</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-[190px] justify-between font-normal" data-testid="select-subsidiary-filter">
                    <span className="truncate">{selectedSubsidiaryName ?? "All Subsidiaries"}</span>
                    <ChevronDown className="h-4 w-4 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[240px] p-2">
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                    onClick={() => setSubsidiaryFilter("all")}
                  >
                    <Checkbox checked={subsidiaryFilter === "all"} />
                    All Subsidiaries
                  </button>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                    onClick={() => setSubsidiaryFilter("none")}
                  >
                    <Checkbox checked={subsidiaryFilter === "none"} />
                    No Subsidiary
                  </button>
                  {subsidiaries?.map((s) => {
                    const selected = subsidiaryFilter !== "all" && subsidiaryFilter !== "none"
                      && subsidiaryFilter.split(",").includes(String(s.id));
                    return (
                      <button
                        type="button"
                        key={s.id}
                        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent"
                        onClick={() => {
                          const current = subsidiaryFilter === "all" || subsidiaryFilter === "none"
                            ? [] : subsidiaryFilter.split(",");
                          const next = selected
                            ? current.filter((id) => id !== String(s.id))
                            : [...current, String(s.id)];
                          setSubsidiaryFilter(next.length ? next.join(",") : "all");
                        }}
                      >
                        <Checkbox checked={selected} />
                        <span className="truncate">{s.name}</span>
                      </button>
                    );
                  })}
                </PopoverContent>
              </Popover>
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">Start Date</label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => handleCustomDateChange("start", e.target.value)}
                className="w-40"
                data-testid="input-start-date"
              />
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">End Date</label>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => handleCustomDateChange("end", e.target.value)}
                className="w-40"
                data-testid="input-end-date"
              />
            </div>
            <Button
              variant="secondary"
              onClick={handleReset}
              data-testid="button-reset-filter"
            >
              Reset
            </Button>
            <Button
              variant="default"
              onClick={handleExportPdf}
              disabled={isExportingPdf}
              data-testid="button-export-pdf"
            >
              {isExportingPdf ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Generating...
                </>
              ) : (
                <>
                  <Download className="w-4 h-4 mr-2" />
                  Export PDF
                </>
              )}
            </Button>
          </div>
        </header>

        <div ref={reportRef} className="grid gap-6 mb-8">
          <Card data-pdf-card className="p-6">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Trailing 4 Weeks Report</h3>
                <p className="text-sm text-muted-foreground">Inflows and outflows for the past 4 weeks (always current, follows the subsidiary filter)</p>
              </div>
              {renderCardPdfButton("Trailing 4 Weeks Report", "trailing-4-weeks")}
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Inflow</p>
                <p className="text-2xl font-bold text-foreground mt-1" data-testid="text-t4w-total-inflow">${weeklyData.trailing4WeeksInflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Outflow</p>
                <p className="text-2xl font-bold text-destructive mt-1" data-testid="text-t4w-total-outflow">${weeklyData.trailing4WeeksOutflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Net Flow</p>
                <p className={`text-2xl font-bold mt-1 ${weeklyData.trailing4WeeksNet >= 0 ? "text-foreground" : "text-destructive"}`} data-testid="text-t4w-net-flow">
                  ${weeklyData.trailing4WeeksNet.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2 mt-4">
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Avg Weekly Inflow</p>
                <p className="text-2xl font-bold text-foreground mt-1" data-testid="text-t4w-avg-inflow">${weeklyData.trailing4WeeksAvgInflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Avg Weekly Outflow</p>
                <p className="text-2xl font-bold text-destructive mt-1" data-testid="text-t4w-avg-outflow">${weeklyData.trailing4WeeksAvgOutflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Avg Daily Inflow</p>
                <p className="text-2xl font-bold text-foreground mt-1" data-testid="text-t4w-avg-daily-inflow">${weeklyData.trailing4WeeksAvgDailyInflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Avg Daily Outflow</p>
                <p className="text-2xl font-bold text-destructive mt-1" data-testid="text-t4w-avg-daily-outflow">${weeklyData.trailing4WeeksAvgDailyOutflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
            </div>
          </Card>

          <Card data-pdf-card className="p-6">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Period Summary</h3>
                <p className="text-sm text-muted-foreground">
                  {startDate && endDate 
                    ? `Inflows and outflows from ${startDate} to ${endDate}` 
                    : startDate 
                      ? `Inflows and outflows from ${startDate}` 
                      : endDate 
                        ? `Inflows and outflows until ${endDate}`
                        : "Inflows and outflows for all time (use filters above to change)"}
                </p>
              </div>
              {renderCardPdfButton("Period Summary", "period-summary")}
            </div>
            <div className="grid gap-4 md:grid-cols-4">
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Inflow</p>
                <p className="text-2xl font-bold text-foreground mt-1">${weeklyData.totalInflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Outflow</p>
                <p className="text-2xl font-bold text-destructive mt-1">${weeklyData.totalOutflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Net Flow</p>
                <p className={`text-2xl font-bold mt-1 ${weeklyData.netFlow >= 0 ? "text-foreground" : "text-destructive"}`}>
                  ${weeklyData.netFlow.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Transactions</p>
                <p className="text-2xl font-bold text-foreground mt-1">{weeklyData.transactionCount.toLocaleString()}</p>
              </div>
            </div>
          </Card>

          <Card data-pdf-card className="p-6">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Weekly Inflows & Outflows</h3>
                <p className="text-sm text-muted-foreground">Income and spending by week (click bars to view transactions)</p>
              </div>
              {renderCardPdfButton("Weekly Inflows & Outflows", "weekly-inflows-outflows")}
            </div>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={weeklyData.weekly}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="week" stroke="hsl(var(--muted-foreground))" />
                <YAxis stroke="hsl(var(--muted-foreground))" />
                <Tooltip 
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                  }}
                  formatter={(value) => `$${Number(value).toFixed(2)}`}
                />
                <Legend />
                <Bar 
                  dataKey="inflow" 
                  fill="hsl(var(--muted-foreground))" 
                  name="Inflow ($)" 
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.inflowTxns) {
                      setDrilldownTitle(`Inflows - Week of ${data.week}`);
                      setDrilldownTransactions(data.inflowTxns);
                      setDrilldownOpen(true);
                    }
                  }}
                />
                <Bar 
                  dataKey="outflow" 
                  fill="hsl(var(--destructive))" 
                  name="Outflow ($)" 
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.outflowTxns) {
                      setDrilldownTitle(`Outflows - Week of ${data.week}`);
                      setDrilldownTransactions(data.outflowTxns);
                      setDrilldownOpen(true);
                    }
                  }}
                />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-all-time-cash">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">All-Time Cash Activity</h3>
                <p className="text-sm text-muted-foreground">Monthly inflows and outflows across the entire transaction history (click a dot to view transactions, ignores the date filter but follows the subsidiary filter)</p>
              </div>
              {renderCardPdfButton("All-Time Cash Activity", "all-time-cash")}
            </div>
            {allTimeMonthlyData.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <p>No transaction data available yet.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={350}>
                <LineChart data={allTimeMonthlyData} margin={{ top: 10, right: 30, left: 10, bottom: 40 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="month"
                    stroke="hsl(var(--muted-foreground))"
                    angle={-45}
                    textAnchor="end"
                    height={70}
                    interval="preserveStartEnd"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                    formatter={(value) => `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                  />
                  <Legend />
                  <Line
                    type="monotone"
                    dataKey="inflow"
                    stroke="hsl(142, 71%, 45%)"
                    strokeWidth={2}
                    name="Inflow ($)"
                    dot={(props: MonthDotProps) => renderMonthDot(props, "inflow", 5)}
                    activeDot={(props: MonthDotProps) => renderMonthDot(props, "inflow", 8)}
                  />
                  <Line
                    type="monotone"
                    dataKey="outflow"
                    stroke="hsl(var(--destructive))"
                    strokeWidth={2}
                    name="Outflow ($)"
                    dot={(props: MonthDotProps) => renderMonthDot(props, "outflow", 5)}
                    activeDot={(props: MonthDotProps) => renderMonthDot(props, "outflow", 8)}
                  />
                  <Line
                    type="monotone"
                    dataKey="cashBalance"
                    stroke="hsl(217, 91%, 60%)"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    name="Cash Balance ($)"
                    connectNulls
                    dot={{ r: 4, fill: "hsl(217, 91%, 60%)" }}
                    activeDot={{ r: 6, fill: "hsl(217, 91%, 60%)" }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}

            <div className="mt-6 pt-6 border-t border-border" data-pdf-hide>
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h4 className="text-sm font-semibold text-foreground">Month-End Cash Balances</h4>
                  <p className="text-xs text-muted-foreground">Enter the cash balance at the end of each month to plot it on the chart above.</p>
                  {selectedSubsidiaryName && (
                    <p className="text-xs text-amber-600 dark:text-amber-400" data-testid="text-balances-all-subs-note">
                      Month-end balances are company-wide (all subsidiaries) — they are not filtered to {selectedSubsidiaryName}.
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2 mb-3">
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Month</label>
                  <Input
                    type="month"
                    value={balanceMonthInput}
                    onChange={(e) => setBalanceMonthInput(e.target.value)}
                    className="h-9 w-40"
                    data-testid="input-balance-month"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Ending Cash Balance ($)</label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 125000.00"
                    value={balanceAmountInput}
                    onChange={(e) => setBalanceAmountInput(e.target.value)}
                    className="h-9 w-48"
                    data-testid="input-balance-amount"
                  />
                </div>
                <Button
                  size="sm"
                  onClick={handleSaveBalance}
                  disabled={saveBalanceMutation.isPending || !balanceAmountInput}
                  data-testid="button-save-balance"
                >
                  <Plus className="w-4 h-4 mr-1" />
                  {balancesByMonth.has(balanceMonthInput) ? "Update" : "Add"}
                </Button>
              </div>
              {sortedBalances.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No month-end balances entered yet.</p>
              ) : (
                <div className="max-h-48 overflow-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="h-8 text-xs">Month</TableHead>
                        <TableHead className="h-8 text-xs text-right">Ending Balance</TableHead>
                        <TableHead className="h-8 text-xs w-24"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sortedBalances.map((b) => (
                        <TableRow key={b.id} data-testid={`row-balance-${b.month}`}>
                          <TableCell className="py-2 text-sm">{format(new Date(`${b.month}-01T00:00:00`), "MMM yyyy")}</TableCell>
                          <TableCell className="py-2 text-sm text-right font-mono">
                            ${Number(b.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="py-2 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2"
                                onClick={() => {
                                  setBalanceMonthInput(b.month);
                                  setBalanceAmountInput(String(Number(b.amount)));
                                }}
                                data-testid={`button-edit-balance-${b.month}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-destructive hover:text-destructive"
                                onClick={() => deleteBalanceMutation.mutate(b.id)}
                                disabled={deleteBalanceMutation.isPending}
                                data-testid={`button-delete-balance-${b.month}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-yoy-comparison">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Year-over-Year YTD Comparison</h3>
                <p className="text-sm text-muted-foreground">
                  Compare year-to-date inflows and outflows between two years through a chosen month (click a bar to view transactions, ignores the date filter but follows the subsidiary filter)
                </p>
              </div>
              {renderCardPdfButton("Year-over-Year YTD Comparison", "yoy-comparison")}
            </div>

            <div className="flex flex-wrap items-end gap-4 mb-6" data-pdf-hide>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Through month</label>
                <Select value={String(yoyThroughMonth)} onValueChange={(v) => setYoyThroughMonth(Number(v))}>
                  <SelectTrigger className="w-40" data-testid="select-yoy-through-month">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONTH_NAMES.map((name, i) => (
                      <SelectItem key={i} value={String(i + 1)} data-testid={`option-yoy-month-${i + 1}`}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Current year</label>
                <Select value={String(yoyCurrentYear)} onValueChange={(v) => setYoyCurrentYear(Number(v))}>
                  <SelectTrigger className="w-28" data-testid="select-yoy-current-year">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {yoyAvailableYears.map((yr) => (
                      <SelectItem key={yr} value={String(yr)} data-testid={`option-yoy-current-${yr}`}>{yr}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Compare to year</label>
                <Select value={String(yoyPriorYear)} onValueChange={(v) => setYoyPriorYear(Number(v))}>
                  <SelectTrigger className="w-28" data-testid="select-yoy-prior-year">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {yoyAvailableYears.map((yr) => (
                      <SelectItem key={yr} value={String(yr)} data-testid={`option-yoy-prior-${yr}`}>{yr}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground pb-2">
                YTD = Jan through {MONTH_NAMES[yoyThroughMonth - 1]}
              </p>
            </div>

            <ResponsiveContainer width="100%" height={350}>
              <BarChart data={yoyComparisonData} margin={{ top: 10, right: 30, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="name" stroke="hsl(var(--muted-foreground))" />
                <YAxis
                  stroke="hsl(var(--muted-foreground))"
                  tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                  }}
                  formatter={(value) => `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                />
                <Legend />
                <Bar
                  dataKey="priorValue"
                  fill="hsl(var(--muted-foreground))"
                  name={`${yoyPriorYear} YTD ($)`}
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.priorTxns) {
                      setDrilldownTitle(`${data.name} - ${yoyPriorYear} YTD (Jan–${MONTH_NAMES[yoyThroughMonth - 1]})`);
                      setDrilldownTransactions(data.priorTxns);
                      setDrilldownOpen(true);
                    }
                  }}
                />
                <Bar
                  dataKey="currValue"
                  fill="hsl(217, 91%, 60%)"
                  name={`${yoyCurrentYear} YTD ($)`}
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.currTxns) {
                      setDrilldownTitle(`${data.name} - ${yoyCurrentYear} YTD (Jan–${MONTH_NAMES[yoyThroughMonth - 1]})`);
                      setDrilldownTransactions(data.currTxns);
                      setDrilldownOpen(true);
                    }
                  }}
                />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-line-of-credit-proceeds">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Line of Credit Activity</h3>
                <p className="text-sm text-muted-foreground">
                  Monthly draws and paydowns on the line of credit, shown separately from the other charts.
                  {locMonthlyData.length > 0 && (
                    <> Total drawn: <span className="font-semibold text-foreground">${locTotalProceeds.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    {" · "}Total paid down: <span className="font-semibold text-foreground">${locTotalPaydowns.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>.</>
                  )}
                </p>
              </div>
              {renderCardPdfButton("Line of Credit Activity", "line-of-credit-proceeds")}
            </div>
            {locMonthlyData.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <p>No line of credit activity recorded yet.</p>
                <p className="text-xs mt-1">Categorize the relevant draws and paydowns as "Line of Credit" to see them here.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={locMonthlyData} margin={{ top: 10, right: 30, left: 10, bottom: 40 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="month"
                    stroke="hsl(var(--muted-foreground))"
                    angle={-45}
                    textAnchor="end"
                    height={70}
                    interval="preserveStartEnd"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                    formatter={(value) => `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                  />
                  <Legend />
                  <Bar
                    dataKey="proceeds"
                    fill="hsl(217, 91%, 60%)"
                    name="LOC Proceeds ($)"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(data: { month?: string; proceedsTxns?: Transaction[] }) => {
                      if (data && data.proceedsTxns && data.proceedsTxns.length > 0) {
                        setDrilldownTitle(`Line of Credit Proceeds - ${data.month}`);
                        setDrilldownTransactions(data.proceedsTxns);
                        setDrilldownOpen(true);
                      }
                    }}
                  />
                  <Bar
                    dataKey="paydowns"
                    fill="hsl(0, 72%, 51%)"
                    name="LOC Paydowns ($)"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(data: { month?: string; paydownTxns?: Transaction[] }) => {
                      if (data && data.paydownTxns && data.paydownTxns.length > 0) {
                        setDrilldownTitle(`Line of Credit Paydowns - ${data.month}`);
                        setDrilldownTransactions(data.paydownTxns);
                        setDrilldownOpen(true);
                      }
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-motion-museum">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Motion Museum</h3>
                <p className="text-sm text-muted-foreground">
                  Monthly inflows and outflows categorized to Motion Museum. These transactions are excluded from every other chart on this page.
                  {motionMuseumMonthlyData.length > 0 && (
                    <>
                      {" "}Inflows: <span className="font-semibold text-emerald-600 dark:text-emerald-400">${motionMuseumTotals.inflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                      {" · "}Outflows: <span className="font-semibold text-destructive">${motionMuseumTotals.outflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                      {" · "}Net: <span className={`font-semibold ${motionMuseumTotals.net >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>${motionMuseumTotals.net.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>.
                    </>
                  )}
                </p>
              </div>
              {renderCardPdfButton("Motion Museum", "motion-museum")}
            </div>
            {motionMuseumMonthlyData.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <p>No Motion Museum transactions yet.</p>
                <p className="text-xs mt-1">Create a category named "Motion Museum" and assign transactions to it to see them here.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={motionMuseumMonthlyData} margin={{ top: 10, right: 30, left: 10, bottom: 40 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="month"
                    stroke="hsl(var(--muted-foreground))"
                    angle={-45}
                    textAnchor="end"
                    height={70}
                    interval="preserveStartEnd"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                    formatter={(value) => `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                  />
                  <Legend />
                  <Bar
                    dataKey="inflow"
                    fill="hsl(142, 71%, 45%)"
                    name="Inflows ($)"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(data: { month?: string; inflowTxns?: Transaction[] }) => {
                      if (data && data.inflowTxns && data.inflowTxns.length > 0) {
                        setDrilldownTitle(`Motion Museum Inflows - ${data.month}`);
                        setDrilldownTransactions(data.inflowTxns);
                        setDrilldownOpen(true);
                      }
                    }}
                  />
                  <Bar
                    dataKey="outflow"
                    fill="hsl(var(--destructive))"
                    name="Outflows ($)"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(data: { month?: string; outflowTxns?: Transaction[] }) => {
                      if (data && data.outflowTxns && data.outflowTxns.length > 0) {
                        setDrilldownTitle(`Motion Museum Outflows - ${data.month}`);
                        setDrilldownTransactions(data.outflowTxns);
                        setDrilldownOpen(true);
                      }
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-cash-vs-pnl">
            <div className="mb-4 flex items-start justify-between gap-4 flex-wrap">
              <div className="flex items-start gap-2">
                <div>
                  <h3 className="text-lg font-semibold text-foreground mb-1">Actual Cash vs P&L by Category</h3>
                  <p className="text-sm text-muted-foreground">
                    Cash received (or paid out) per category in {cvpMonthLabel}, side-by-side with the P&L amount you booked for that category.
                    Enter the P&L numbers in the table below. Excludes internal transfers, owner's loan, Motion Museum, and line-of-credit draws.
                  </p>
                  {selectedSubsidiaryName && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-1" data-testid="text-cvp-all-subs-note">
                      Cash figures are filtered to {selectedSubsidiaryName}, but P&L amounts are company-wide (all subsidiaries) — they have no subsidiary assignment, so variances compare different scopes.
                    </p>
                  )}
                </div>
                {renderCardPdfButton("Actual Cash vs P&L by Category", "cash-vs-pnl")}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button variant="outline" size="sm" onClick={() => setPnlImportOpen(true)} data-testid="button-import-pnl">
                  <Upload className="w-4 h-4 mr-1" /> Import P&L from Excel
                </Button>
                <Button variant="outline" size="sm" onClick={() => shiftCvpMonth(-1)} data-testid="button-cvp-prev-month">◀ Prev</Button>
                <Input
                  type="month"
                  value={cvpMonth}
                  onChange={(e) => e.target.value && setCvpMonth(e.target.value)}
                  className="w-[160px]"
                  data-testid="input-cvp-month"
                />
                <Button variant="outline" size="sm" onClick={() => shiftCvpMonth(1)} data-testid="button-cvp-next-month">Next ▶</Button>
              </div>
            </div>
            {cvpChartData.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <p>No cash or P&L activity for {cvpMonthLabel} yet.</p>
                <p className="text-xs mt-1">Enter P&L amounts below or import transactions to populate this chart.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={340}>
                <BarChart data={cvpChartDataWithYtd} margin={{ top: 10, right: 30, left: 10, bottom: 80 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="categoryName"
                    stroke="hsl(var(--muted-foreground))"
                    angle={-45}
                    textAnchor="end"
                    height={100}
                    interval={0}
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                  />
                  <Tooltip content={<CvpChartTooltip />} cursor={{ fill: "hsl(var(--muted) / 0.3)" }} />
                  <Legend />
                  <Bar
                    dataKey="ytdVariance"
                    name="YTD Variance (Cash − P&L)"
                    radius={[4, 4, 0, 0]}
                    cursor="pointer"
                    onClick={(d: { categoryId?: number }) => {
                      if (d?.categoryId === -1001 || d?.categoryId === -1002) downloadCvpRollupCsv(d.categoryId);
                    }}
                  >
                    {cvpChartDataWithYtd.map((d) => (
                      <Cell key={d.categoryId} fill={cvpVarianceFill(d.categoryId, d.ytdVariance)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
            {cvpChartData.some((r) => r.categoryId === -1001 || r.categoryId === -1002) && (
              <div className="mt-3 flex flex-wrap gap-2 justify-end">
                {cvpChartData.some((r) => r.categoryId === -1001) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => downloadCvpRollupCsv(-1001)}
                    data-testid="button-download-other-revenue-csv"
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Download Other Revenue detail (CSV)
                  </Button>
                )}
                {cvpChartData.some((r) => r.categoryId === -1002) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => downloadCvpRollupCsv(-1002)}
                    data-testid="button-download-other-expense-csv"
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Download Other Expense detail (CSV)
                  </Button>
                )}
              </div>
            )}

            <div className="mt-6">
              <div className="flex items-center justify-between gap-2 mb-2">
                <p className="text-sm font-medium">Edit P&L amounts for {cvpMonthLabel}</p>
                <Input
                  type="text"
                  placeholder="Search categories..."
                  value={cvpSearch}
                  onChange={(e) => setCvpSearch(e.target.value)}
                  className="w-[260px]"
                  data-testid="input-cvp-search"
                />
              </div>
              <div className="border rounded-md">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <button type="button" onClick={() => toggleCvpSort("category")} className="flex items-center hover:text-foreground transition-colors" data-testid="sort-cvp-category">
                          Category {cvpSortField === "category" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[200px]">
                        <button type="button" onClick={() => toggleCvpSort("pnl")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-pnl">
                          P&L Booked {cvpSortField === "pnl" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[160px]">
                        <button type="button" onClick={() => toggleCvpSort("cash")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-cash">
                          Actual Cash {cvpSortField === "cash" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[170px]">
                        <button type="button" onClick={() => toggleCvpSort("variance")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-variance">
                          Month Variance (Cash − P&L) {cvpSortField === "variance" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[140px]">
                        <button type="button" onClick={() => toggleCvpSort("ytdPnl")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-ytd-pnl">
                          YTD P&L {cvpSortField === "ytdPnl" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[140px]">
                        <button type="button" onClick={() => toggleCvpSort("ytdCash")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-ytd-cash">
                          YTD Cash {cvpSortField === "ytdCash" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[170px]">
                        <button type="button" onClick={() => toggleCvpSort("ytdVariance")} className="flex items-center justify-end ml-auto hover:text-foreground transition-colors" data-testid="sort-cvp-ytd-variance">
                          YTD Variance (Cash − P&L) {cvpSortField === "ytdVariance" ? (cvpSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(() => {
                      const baseRows = cvpSearch.trim()
                        ? cvpRows.filter((r) => r.categoryName.toLowerCase().includes(cvpSearch.trim().toLowerCase()))
                        : cvpChartData;
                      const dir = cvpSortDir === "asc" ? 1 : -1;
                      const tableRows = [...baseRows].sort((a, b) => {
                        if (cvpSortField === "category") return a.categoryName.localeCompare(b.categoryName) * dir;
                        if (cvpSortField === "pnl") return (a.pnl - b.pnl) * dir;
                        if (cvpSortField === "cash") return (a.cash - b.cash) * dir;
                        if (cvpSortField === "variance") return (a.variance - b.variance) * dir;
                        if (cvpSortField === "ytdPnl") {
                          return (cvpYtdForCategory(a.categoryId).pnl - cvpYtdForCategory(b.categoryId).pnl) * dir;
                        }
                        if (cvpSortField === "ytdCash") {
                          return (cvpYtdForCategory(a.categoryId).cash - cvpYtdForCategory(b.categoryId).cash) * dir;
                        }
                        if (cvpSortField === "ytdVariance") {
                          const av = cvpYtdForCategory(a.categoryId).variance;
                          const bv = cvpYtdForCategory(b.categoryId).variance;
                          return (av - bv) * dir;
                        }
                        return 0;
                      });
                      if (tableRows.length === 0) {
                        return (
                          <TableRow>
                            <TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                              No categories to show.
                            </TableCell>
                          </TableRow>
                        );
                      }
                      return tableRows.map((r) => {
                        const isRollup = r.categoryId < 0;
                        const draft = cvpDrafts[r.categoryId];
                        const currentValue = draft !== undefined ? draft : r.pnl ? String(r.pnl) : "";
                        return (
                          <TableRow key={r.categoryId} data-testid={`cvp-row-${r.categoryId}`}>
                            <TableCell className="font-medium">
                              {r.categoryName}
                              {isRollup && (
                                <span className="ml-2 text-xs text-muted-foreground">(rolled up — search to edit individual categories)</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {isRollup ? (
                                <span className="font-mono text-muted-foreground">${r.pnl.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                              ) : (
                                <div className="flex items-center justify-end gap-2">
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    value={currentValue}
                                    placeholder="0.00"
                                    onChange={(e) => setCvpDrafts((prev) => ({ ...prev, [r.categoryId]: e.target.value }))}
                                    onKeyDown={(e) => { if (e.key === "Enter") handleSavePnl(r.categoryId); }}
                                    className="w-[120px] text-right font-mono"
                                    data-testid={`input-cvp-pnl-${r.categoryId}`}
                                  />
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={draft === undefined || savePnlMutation.isPending}
                                    onClick={() => handleSavePnl(r.categoryId)}
                                    data-testid={`button-cvp-save-${r.categoryId}`}
                                  >
                                    Save
                                  </Button>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-right font-mono">
                              ${r.cash.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                            <TableCell className={`text-right font-mono ${cvpVarianceClass(r.categoryId, r.variance)}`}>
                              {r.variance > 0 ? "+" : ""}${r.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                            {(() => {
                              const ytd = cvpYtdForCategory(r.categoryId);
                              return (
                                <>
                                  <TableCell className="text-right font-mono" data-testid={`text-cvp-ytd-pnl-${r.categoryId}`}>
                                    ${ytd.pnl.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                  </TableCell>
                                  <TableCell className="text-right font-mono" data-testid={`text-cvp-ytd-cash-${r.categoryId}`}>
                                    ${ytd.cash.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                  </TableCell>
                                  <TableCell
                                    className={`text-right font-mono ${cvpVarianceClass(r.categoryId, ytd.variance)}`}
                                    data-testid={`text-cvp-ytd-variance-${r.categoryId}`}
                                  >
                                    {ytd.variance > 0 ? "+" : ""}${ytd.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                  </TableCell>
                                </>
                              );
                            })()}
                          </TableRow>
                        );
                      });
                    })()}
                  </TableBody>
                  {cvpVisibleRows.length > 0 && (
                    <TableFooter>
                      <TableRow data-testid="cvp-totals-row">
                        <TableCell className="font-semibold">Total (visible rows)</TableCell>
                        <TableCell className="text-right font-mono font-semibold" data-testid="text-cvp-total-pnl">
                          ${cvpTotals.pnl.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold" data-testid="text-cvp-total-cash">
                          ${cvpTotals.cash.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className={`text-right font-mono font-semibold ${cvpTotals.variance === 0 ? "text-muted-foreground" : cvpTotals.variance > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`} data-testid="text-cvp-total-variance">
                          {cvpTotals.variance > 0 ? "+" : ""}${cvpTotals.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold" data-testid="text-cvp-total-ytd-pnl">
                          {cvpYtdTotals.pnl < 0 ? "-" : ""}${Math.abs(cvpYtdTotals.pnl).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold" data-testid="text-cvp-total-ytd-cash">
                          {cvpYtdTotals.cash < 0 ? "-" : ""}${Math.abs(cvpYtdTotals.cash).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className={`text-right font-mono font-semibold ${cvpYtdTotals.variance === 0 ? "text-muted-foreground" : cvpYtdTotals.variance > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`} data-testid="text-cvp-total-ytd-variance">
                          {cvpYtdTotals.variance > 0 ? "+" : ""}${cvpYtdTotals.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </TableCell>
                      </TableRow>
                    </TableFooter>
                  )}
                </Table>
              </div>
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3" data-testid="cvp-ytd-summary">
                <div className="border rounded-md p-3">
                  <p className="text-xs text-muted-foreground">YTD Net P&L Booked ({cvpYtdTotals.year})</p>
                  <p className="text-lg font-semibold font-mono" data-testid="text-cvp-ytd-pnl">
                    {cvpYtdTotals.pnl < 0 ? "-" : ""}${Math.abs(cvpYtdTotals.pnl).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </p>
                </div>
                <div className="border rounded-md p-3">
                  <p className="text-xs text-muted-foreground">YTD Net Cash ({cvpYtdTotals.year})</p>
                  <p className="text-lg font-semibold font-mono" data-testid="text-cvp-ytd-cash">
                    {cvpYtdTotals.cash < 0 ? "-" : ""}${Math.abs(cvpYtdTotals.cash).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </p>
                </div>
                <div className="border rounded-md p-3">
                  <p className="text-xs text-muted-foreground">YTD Variance (Cash − P&L)</p>
                  <p
                    className={`text-lg font-semibold font-mono ${cvpYtdTotals.variance === 0 ? "text-muted-foreground" : cvpYtdTotals.variance > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}
                    data-testid="text-cvp-ytd-variance"
                  >
                    {cvpYtdTotals.variance > 0 ? "+" : ""}${cvpYtdTotals.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                Per-category numbers are absolute (income or expense). The totals row and YTD tiles are <strong>net</strong> (revenue − expense), so they reflect overall profitability rather than a sum of inflows and outflows. Variance = Net Cash − Net P&L Booked. YTD totals cover January through {cvpMonthLabel}.
              </p>
            </div>
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-cvp-monthly-variance">
            <div className="mb-4 flex items-start justify-between gap-4 flex-wrap">
              <div className="flex items-start gap-2">
                <div>
                  <h3 className="text-lg font-semibold text-foreground mb-1">Cash vs P&L Variance by Month</h3>
                  <p className="text-sm text-muted-foreground">
                    Month-over-month variance (Cash − P&L) for inflows, outflows, and net cash. Above the dashed zero line, cash ran ahead of the P&L; below it, cash lagged. Same exclusions as the category card. Shows months through {cvpMonthLabel} (set by the month picker on the card above) that have both cash activity and P&L amounts.
                  </p>
                </div>
                {renderCardPdfButton("Cash vs P&L Variance by Month", "cvp-monthly-variance")}
              </div>
            </div>
            {cvpMonthlyVariance.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <p>No months with both cash activity and P&L amounts yet.</p>
                <p className="text-xs mt-1">Import your P&L to populate this chart.</p>
              </div>
            ) : (
              <>
                <ResponsiveContainer width="100%" height={320}>
                  <LineChart data={cvpMonthlyVariance} margin={{ top: 10, right: 30, left: 10, bottom: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" tick={{ fontSize: 12 }} />
                    <YAxis
                      stroke="hsl(var(--muted-foreground))"
                      tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                    />
                    <Tooltip
                      formatter={(value: number, name: string) => [
                        `${value > 0 ? "+" : ""}$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
                        name,
                      ]}
                      labelStyle={{ color: "hsl(var(--foreground))" }}
                      contentStyle={{ backgroundColor: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: "6px" }}
                    />
                    <Legend />
                    <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" />
                    <Line type="monotone" dataKey="inflowVariance" name="Inflow Variance" stroke="hsl(160 84% 39%)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                    <Line type="monotone" dataKey="outflowVariance" name="Outflow Variance" stroke="hsl(0 72% 51%)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                    <Line type="monotone" dataKey="netVariance" name="Net Variance (Cash Net − P&L Net)" stroke="hsl(217 91% 60%)" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                  </LineChart>
                </ResponsiveContainer>
                <div className="mt-4 border rounded-md overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Month</TableHead>
                        <TableHead className="text-right">Cash In</TableHead>
                        <TableHead className="text-right">P&L In</TableHead>
                        <TableHead className="text-right">Inflow Var</TableHead>
                        <TableHead className="text-right">Cash Out</TableHead>
                        <TableHead className="text-right">P&L Out</TableHead>
                        <TableHead className="text-right">Outflow Var</TableHead>
                        <TableHead className="text-right">Cash Net</TableHead>
                        <TableHead className="text-right">P&L Net</TableHead>
                        <TableHead className="text-right">Net Var</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cvpMonthlyVariance.map((r) => (
                        <TableRow key={r.month} data-testid={`row-cvp-monthly-${r.month}`}>
                          <TableCell className="font-medium">{r.label}</TableCell>
                          <TableCell className="text-right font-mono text-sm">${r.cashIn.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                          <TableCell className="text-right font-mono text-sm">${r.pnlIn.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                          <TableCell className={`text-right font-mono text-sm ${r.inflowVariance === 0 ? "text-muted-foreground" : r.inflowVariance > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>
                            {r.inflowVariance > 0 ? "+" : ""}${r.inflowVariance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right font-mono text-sm">${r.cashOut.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                          <TableCell className="text-right font-mono text-sm">${r.pnlOut.toLocaleString(undefined, { minimumFractionDigits: 2 })}</TableCell>
                          <TableCell className={`text-right font-mono text-sm ${r.outflowVariance === 0 ? "text-muted-foreground" : r.outflowVariance > 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
                            {r.outflowVariance > 0 ? "+" : ""}${r.outflowVariance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className={`text-right font-mono text-sm ${r.cashNet === 0 ? "text-muted-foreground" : r.cashNet > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>
                            {r.cashNet > 0 ? "+" : ""}${r.cashNet.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className={`text-right font-mono text-sm ${r.pnlNet === 0 ? "text-muted-foreground" : r.pnlNet > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>
                            {r.pnlNet > 0 ? "+" : ""}${r.pnlNet.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className={`text-right font-mono text-sm font-semibold ${r.netVariance === 0 ? "text-muted-foreground" : r.netVariance > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>
                            {r.netVariance > 0 ? "+" : ""}${r.netVariance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </Card>

          <Card data-pdf-card className="p-6">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-foreground mb-2">Income & Spending by Category</h3>
                <p className="text-sm text-muted-foreground">Top 10 categories by combined income and spending (click bars to view transactions)</p>
              </div>
              {renderCardPdfButton("Income & Spending by Category", "income-spending-category")}
            </div>
            <ResponsiveContainer width="100%" height={500}>
              <BarChart data={weeklyData.combinedCategoryBreakdown} layout="vertical" margin={{ top: 10, right: 30, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis
                  type="number"
                  stroke="hsl(var(--muted-foreground))"
                  tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  stroke="hsl(var(--muted-foreground))"
                  width={160}
                  tick={{ fontSize: 12 }}
                  interval={0}
                />
                <Tooltip 
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                  }}
                  formatter={(value) => `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                />
                <Legend />
                <Bar 
                  dataKey="income" 
                  fill="hsl(var(--muted-foreground))" 
                  name="Income ($)" 
                  radius={[0, 4, 4, 0]} 
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.incomeTxns && data.incomeTxns.length > 0) {
                      openDrilldown(`Income - ${data.name}`, data.incomeTxns, data.incomeBreakdown);
                    }
                  }}
                />
                <Bar 
                  dataKey="spending" 
                  fill="hsl(var(--destructive))" 
                  name="Spending ($)" 
                  radius={[0, 4, 4, 0]} 
                  cursor="pointer"
                  onClick={(data) => {
                    if (data && data.spendingTxns && data.spendingTxns.length > 0) {
                      openDrilldown(`Spending - ${data.name}`, data.spendingTxns, data.spendingBreakdown);
                    }
                  }}
                />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card data-pdf-card className="p-6" data-testid="card-forecast-vs-actual">
            <div className="flex items-start justify-between mb-4 gap-4 flex-wrap">
              <div className="flex items-start gap-2">
                <div>
                  <h3 className="text-lg font-semibold text-foreground mb-1">Forecast vs Actual (Weekly)</h3>
                  <p className="text-sm text-muted-foreground">
                    Net cash for the week of {format(fvaWeekRange.start, "MMM d, yyyy")} – {format(fvaWeekRange.end, "MMM d, yyyy")}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1" data-testid="text-fva-provenance">
                    Forecast values are entered manually and saved as a snapshot for this week.
                  </p>
                  {fvaEditableEntityId === null && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-1" data-testid="text-fva-scope-note">
                      Select one subsidiary to enter or edit its forecast. This view currently combines the selected subsidiaries.
                    </p>
                  )}
                </div>
                {renderCardPdfButton("Forecast vs Actual (Weekly)", "forecast-vs-actual")}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => shiftFvaWeek(-1)}
                  data-testid="button-fva-prev-week"
                >
                  ◀ Prev
                </Button>
                <Input
                  type="date"
                  value={fvaWeekStart}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    const [y, m, d] = v.split("-").map(Number);
                    const picked = new Date(y, (m ?? 1) - 1, d ?? 1);
                    setFvaWeekStart(format(startOfWeek(picked, { weekStartsOn: 1 }), "yyyy-MM-dd"));
                  }}
                  className="w-[160px]"
                  data-testid="input-fva-week"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => shiftFvaWeek(1)}
                  data-testid="button-fva-next-week"
                >
                  Next ▶
                </Button>
                <Select value={fvaCategoryFilter} onValueChange={setFvaCategoryFilter}>
                  <SelectTrigger className="w-[200px]" data-testid="select-fva-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All categories</SelectItem>
                    {fvaRows.map((r) => (
                      <SelectItem key={r.categoryId} value={String(r.categoryId)}>
                        {r.categoryName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {!fvaHasChartData ? (
              <p className="text-sm text-muted-foreground py-8 text-center">
                No forecast or actual data for this week. Enter forecast amounts below to get started.
              </p>
            ) : (
              <ResponsiveContainer width="100%" height={320}>
                <BarChart data={fvaChartData} margin={{ top: 10, right: 30, left: 10, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="category"
                    interval={0}
                    tick={{ fontSize: 13 }}
                  />
                  <YAxis tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`} />
                  <Tooltip
                    formatter={(value: number) =>
                      `$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                    }
                  />
                  <Legend />
                  <Bar dataKey="Forecast" fill="hsl(217 91% 60%)" />
                  <Bar dataKey="Actual" fill="hsl(142 71% 45%)" />
                </BarChart>
              </ResponsiveContainer>
            )}

            <div className="mt-6">
              <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                <h4 className="text-sm font-semibold text-foreground">Edit forecasts for this week</h4>
                <Input
                  type="search"
                  placeholder="Search categories to add..."
                  value={fvaSearch}
                  onChange={(e) => setFvaSearch(e.target.value)}
                  className="w-[260px]"
                  data-testid="input-fva-search"
                />
              </div>
              <div className="border rounded-md">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <button
                          type="button"
                          onClick={() => toggleFvaSort("category")}
                          className="flex items-center hover:text-foreground transition-colors"
                          data-testid="sort-fva-category"
                        >
                          Category {fvaSortField === "category" ? (fvaSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[180px]">
                        <button
                          type="button"
                          onClick={() => toggleFvaSort("forecast")}
                          className="flex items-center justify-end ml-auto hover:text-foreground transition-colors"
                          data-testid="sort-fva-forecast"
                        >
                          Forecast {fvaSortField === "forecast" ? (fvaSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[140px]">
                        <button
                          type="button"
                          onClick={() => toggleFvaSort("actual")}
                          className="flex items-center justify-end ml-auto hover:text-foreground transition-colors"
                          data-testid="sort-fva-actual"
                        >
                          Actual {fvaSortField === "actual" ? (fvaSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                      <TableHead className="text-right w-[140px]">
                        <button
                          type="button"
                          onClick={() => toggleFvaSort("variance")}
                          className="flex items-center justify-end ml-auto hover:text-foreground transition-colors"
                          data-testid="sort-fva-variance"
                        >
                          Variance {fvaSortField === "variance" ? (fvaSortDir === "asc" ? <ArrowUp className="ml-1 h-3 w-3" /> : <ArrowDown className="ml-1 h-3 w-3" />) : <ArrowUpDown className="ml-1 h-3 w-3 opacity-50" />}
                        </button>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {fvaFilteredRows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-muted-foreground py-6">
                          No categories to show. Pick a category from the dropdown or enter a forecast below.
                        </TableCell>
                      </TableRow>
                    ) : (
                      fvaFilteredRows.map((r) => {
                        const draft = fvaForecastDrafts[r.categoryId];
                        const currentValue = draft !== undefined ? draft : r.forecast ? String(r.forecast) : "";
                        return (
                          <TableRow key={r.categoryId} data-testid={`fva-row-${r.categoryId}`}>
                            <TableCell className="font-medium">{r.categoryName}</TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-2">
                                <Input
                                  type="text"
                                  inputMode="decimal"
                                  value={currentValue}
                                  placeholder="0.00"
                                  disabled={fvaEditableEntityId === null || r.categoryId < 0}
                                  onChange={(e) =>
                                    setFvaForecastDrafts((prev) => ({
                                      ...prev,
                                      [r.categoryId]: e.target.value,
                                    }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") handleSaveForecast(r.categoryId);
                                  }}
                                  className="w-[120px] text-right font-mono"
                                  data-testid={`input-fva-forecast-${r.categoryId}`}
                                />
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={fvaEditableEntityId === null || r.categoryId < 0 || draft === undefined || saveForecastMutation.isPending}
                                  onClick={() => handleSaveForecast(r.categoryId)}
                                  data-testid={`button-fva-save-${r.categoryId}`}
                                >
                                  Save
                                </Button>
                              </div>
                            </TableCell>
                            <TableCell className="text-right font-mono">
                              ${r.actual.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </TableCell>
                            <TableCell
                              className={`text-right font-mono ${
                                r.variance === 0
                                  ? "text-muted-foreground"
                                  : (r.isIncome ? r.variance > 0 : r.variance < 0)
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-destructive"
                              }`}
                            >
                              {r.variance > 0 ? "+" : ""}
                              ${r.variance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              <span className="ml-2 text-xs text-muted-foreground">
                                {r.isIncome ? "income" : "expense"}
                              </span>
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                  {fvaFilteredRows.length > 0 && (() => {
                    // Totals are NET cash: inflows (income categories) minus
                    // outflows (expense categories), matching the chart's Net Cash.
                    const totalForecast = fvaNetCash.netForecast;
                    const totalActual = fvaNetCash.netActual;
                    const totalVariance = totalActual - totalForecast;
                    const fmtSigned = (n: number) =>
                      `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
                    return (
                      <TableFooter>
                        <TableRow data-testid="fva-inflows-row">
                          <TableCell className="text-muted-foreground">Total Inflows</TableCell>
                          <TableCell className="text-right font-mono text-emerald-600 dark:text-emerald-400" data-testid="text-fva-forecast-inflows">
                            +${fvaNetCash.forecastIn.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right font-mono text-emerald-600 dark:text-emerald-400" data-testid="text-fva-actual-inflows">
                            +${fvaNetCash.actualIn.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground">—</TableCell>
                        </TableRow>
                        <TableRow data-testid="fva-outflows-row">
                          <TableCell className="text-muted-foreground">Total Outflows</TableCell>
                          <TableCell className="text-right font-mono text-destructive" data-testid="text-fva-forecast-outflows">
                            -${fvaNetCash.forecastOut.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right font-mono text-destructive" data-testid="text-fva-actual-outflows">
                            -${fvaNetCash.actualOut.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground">—</TableCell>
                        </TableRow>
                        <TableRow data-testid="fva-totals-row">
                          <TableCell className="font-semibold">Net Total (Inflows − Outflows)</TableCell>
                          <TableCell className="text-right font-mono font-semibold" data-testid="text-fva-total-forecast">
                            {fmtSigned(totalForecast)}
                          </TableCell>
                          <TableCell className="text-right font-mono font-semibold" data-testid="text-fva-total-actual">
                            {fmtSigned(totalActual)}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold ${
                              totalVariance === 0
                                ? "text-muted-foreground"
                                : totalVariance > 0
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-destructive"
                            }`}
                            data-testid="text-fva-total-variance"
                          >
                            {totalVariance > 0 ? "+" : totalVariance < 0 ? "-" : ""}$
                            {Math.abs(totalVariance).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </TableCell>
                        </TableRow>
                      </TableFooter>
                    );
                  })()}
                </Table>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                The chart sums all inflows and all outflows for the week and nets them into net cash, for both forecast and actual.
                Actual inflows/outflows come straight from transaction amounts; forecasts use each category's income/expense type.
                Per-row variance = Actual − Forecast. For expense categories, over-forecast is red and under is green.
                For income categories it's flipped — coming in under forecast is red (missed revenue).
                To follow the math: add up the Total Inflows row and subtract the Total Outflows row to get the Net Total (this is why it's not a straight sum of the category rows above), so it matches the chart's Net Cash.
                To add or rename categories, use the Categories page in the sidebar; every category appears here automatically.
              </p>
            </div>
          </Card>

        </div>
      </main>

      <PnlImportDialog open={pnlImportOpen} onOpenChange={setPnlImportOpen} categories={categories ?? []} />

      {/* Drilldown Dialog for viewing transactions */}
      <Dialog open={drilldownOpen} onOpenChange={handleDrilldownOpenChange}>
        <DialogContent className="max-w-4xl max-h-[85vh]">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between">
              <span>{drilldownTitle}</span>
              <span className="text-sm font-normal text-muted-foreground">
                {filteredDrilldownTransactions.length} transaction{filteredDrilldownTransactions.length !== 1 ? 's' : ''} • 
                Total: ${Math.abs(filteredDrilldownTransactions.reduce((sum, t) => sum + Number(t.amount), 0)).toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span>
            </DialogTitle>
          </DialogHeader>
          {drilldownBreakdown && (
            <div className="space-y-3 mb-2">
              <div className="rounded-md border bg-secondary/30 p-3">
                <p className="text-xs font-medium text-muted-foreground mb-2">Rolled-up categories</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 max-h-32 overflow-y-auto">
                  {drilldownBreakdown.map(b => (
                    <div
                      key={b.category}
                      className="flex justify-between text-xs"
                      data-testid={`breakdown-row-${b.category}`}
                    >
                      <span className="truncate text-foreground">{b.category}</span>
                      <span className="font-mono text-muted-foreground whitespace-nowrap ml-2">
                        ${b.total.toLocaleString(undefined, { minimumFractionDigits: 2 })} ({b.count})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-sm text-muted-foreground">Filter by category:</label>
                <Select value={drilldownCategoryFilter} onValueChange={setDrilldownCategoryFilter}>
                  <SelectTrigger className="w-[240px]" data-testid="select-drilldown-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All categories</SelectItem>
                    {drilldownBreakdown.map(b => (
                      <SelectItem key={b.category} value={b.category}>{b.category}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <ScrollArea className="h-[55vh]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[120px]">
                    <button
                      type="button"
                      onClick={() => toggleDrilldownSort("date")}
                      className="flex items-center hover:text-foreground transition-colors"
                      data-testid="sort-drilldown-date"
                    >
                      Date {renderSortIcon("date")}
                    </button>
                  </TableHead>
                  <TableHead>
                    <button
                      type="button"
                      onClick={() => toggleDrilldownSort("description")}
                      className="flex items-center hover:text-foreground transition-colors"
                      data-testid="sort-drilldown-description"
                    >
                      Description {renderSortIcon("description")}
                    </button>
                  </TableHead>
                  <TableHead className="w-[120px] text-right">
                    <button
                      type="button"
                      onClick={() => toggleDrilldownSort("amount")}
                      className="flex items-center justify-end ml-auto hover:text-foreground transition-colors"
                      data-testid="sort-drilldown-amount"
                    >
                      Amount {renderSortIcon("amount")}
                    </button>
                  </TableHead>
                  <TableHead className="w-[150px]">
                    <button
                      type="button"
                      onClick={() => toggleDrilldownSort("category")}
                      className="flex items-center hover:text-foreground transition-colors"
                      data-testid="sort-drilldown-category"
                    >
                      Category {renderSortIcon("category")}
                    </button>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedDrilldownTransactions
                  .map((t) => (
                    <TableRow key={t.id} data-testid={`drilldown-row-${t.id}`}>
                      <TableCell className="font-mono text-muted-foreground">
                        {format(new Date(t.date), "MMM d, yyyy")}
                      </TableCell>
                      <TableCell className="font-medium">
                        {t.description}
                      </TableCell>
                      <TableCell className={`font-mono text-right ${Number(t.amount) < 0 ? 'text-destructive' : 'text-foreground'}`}>
                        ${Math.abs(Number(t.amount)).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized"}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}
