import { useState, useRef, useMemo, useCallback, memo, useEffect } from "react";
import { format } from "date-fns";
import { 
  Plus, 
  Search, 
  Wand2, 
  Loader2, 
  AlertCircle,
  Upload,
  Trash2,
  X,
  Check,
  ArrowUp,
  ArrowDown,
  Download,
  ChevronLeft,
  ChevronRight,
  Copy,
  ArrowLeftRight
} from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { StatsCard } from "@/components/StatsCard";
import { TransactionForm } from "@/components/TransactionForm";
import { FindDuplicatesDialog } from "@/components/FindDuplicatesDialog";
import { FindTransfersDialog } from "@/components/FindTransfersDialog";
import { useTransactions, useUpdateTransaction, useAutoCodeTransactions } from "@/hooks/use-transactions";
import { useCategories } from "@/hooks/use-categories";
import { useRules } from "@/hooks/use-rules";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { queryClient } from "@/lib/queryClient";
import { api } from "@shared/routes";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import { useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { Transaction, Category, Subsidiary } from "@shared/schema";
import { useQuery } from "@tanstack/react-query";

interface TransactionRowProps {
  transaction: Transaction;
  isSelected: boolean;
  categories: Category[] | undefined;
  subsidiaries: Subsidiary[] | undefined;
  suggestedCategory: Category | null;
  onToggle: (id: number) => void;
  onCheckedChange: (id: number, checked: boolean) => void;
  onUpdateCategory: (data: { id: number; categoryId: number }) => void;
  onUpdateSubsidiary: (id: number, subsidiaryId: number | null) => void;
  onDeclineSuggestion: () => void;
}

const TransactionRow = memo(function TransactionRow({
  transaction: t,
  isSelected,
  categories,
  subsidiaries,
  suggestedCategory,
  onToggle,
  onCheckedChange,
  onUpdateCategory,
  onUpdateSubsidiary,
  onDeclineSuggestion,
}: TransactionRowProps) {
  return (
    <TableRow 
      className="group cursor-pointer"
      onClick={() => onToggle(t.id)}
    >
      <TableCell onClick={(e) => e.stopPropagation()}>
        <Checkbox
          checked={isSelected}
          onCheckedChange={(checked) => onCheckedChange(t.id, checked as boolean)}
          data-testid={`checkbox-transaction-${t.id}`}
        />
      </TableCell>
      <TableCell className="font-mono text-muted-foreground">
        {format(new Date(t.date), "MMM d, yyyy")}
      </TableCell>
      <TableCell className="font-medium text-foreground">
        {t.description}
      </TableCell>
      <TableCell className="font-mono font-medium">
        ${Number(t.amount).toFixed(2)}
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <Select
          defaultValue={t.categoryId?.toString()}
          onValueChange={(val) => onUpdateCategory({ id: t.id, categoryId: parseInt(val) })}
        >
          <SelectTrigger className="h-8 w-full border-transparent bg-transparent hover:bg-muted/50 focus:ring-0 focus:ring-offset-0">
            <SelectValue placeholder="Select..." />
          </SelectTrigger>
          <SelectContent>
            {categories?.map((c) => (
              <SelectItem key={c.id} value={String(c.id)}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <Select
          value={t.subsidiaryId?.toString() || "none"}
          onValueChange={(val) => onUpdateSubsidiary(t.id, val === "none" ? null : parseInt(val))}
        >
          <SelectTrigger className="h-8 w-full border-transparent bg-transparent hover:bg-muted/50 focus:ring-0 focus:ring-offset-0">
            <SelectValue placeholder="Select..." />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            {subsidiaries?.map((s) => (
              <SelectItem key={s.id} value={String(s.id)}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        {t.status === "uncategorized" && suggestedCategory && (
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
              {suggestedCategory.name}
            </Badge>
            <div className="flex gap-1">
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                onClick={() => onUpdateCategory({ id: t.id, categoryId: suggestedCategory.id })}
              >
                <Check className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-destructive hover:text-destructive hover:bg-destructive/5"
                onClick={onDeclineSuggestion}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </TableCell>
      <TableCell>
        <Badge 
          variant={t.status === "categorized" ? "default" : "secondary"}
          className={t.status === "uncategorized" ? "bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200" : "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200 shadow-none"}
        >
          {t.status}
        </Badge>
      </TableCell>
    </TableRow>
  );
});

export default function Dashboard() {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isFindDuplicatesOpen, setIsFindDuplicatesOpen] = useState(false);
  const [isFindTransfersOpen, setIsFindTransfersOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<Array<{ row: number; description: string; reason: string }> | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [batchCategoryId, setBatchCategoryId] = useState<string>("");
  const [batchSubsidiaryId, setBatchSubsidiaryId] = useState<string>("");
  const [isApplyingSuggestions, setIsApplyingSuggestions] = useState(false);
  const [sortField, setSortField] = useState<"date" | "description" | "amount" | "category" | "subsidiary" | "status">("date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [statusFilter, setStatusFilter] = useState<"all" | "uncategorized" | "with-suggestions">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [subsidiaryFilter, setSubsidiaryFilter] = useState<string>("all");
  const [dateFilter, setDateFilter] = useState<"all" | "this-week" | "last-week" | "this-month" | "last-month" | "this-year" | "last-year" | "last-30" | "last-90" | "custom">("all");
  const [customDate, setCustomDate] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 500;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  
  const { data: transactions, isLoading, error } = useTransactions();
  const { data: categories } = useCategories();
  const { data: rules } = useRules();
  const { data: subsidiaries } = useQuery<Subsidiary[]>({ queryKey: ["/api/subsidiaries"] });
  const { mutate: updateTransaction } = useUpdateTransaction();
  const { mutate: autoCode, isPending: isAutoCoding } = useAutoCodeTransactions();

  const updateSubsidiaryMutation = useMutation({
    mutationFn: async ({ id, subsidiaryId }: { id: number; subsidiaryId: number | null }) => {
      return apiRequest("PATCH", `/api/transactions/${id}/subsidiary`, { subsidiaryId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update subsidiary",
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
    },
  });

  const handleUpdateSubsidiary = useCallback((id: number, subsidiaryId: number | null) => {
    updateSubsidiaryMutation.mutate({ id, subsidiaryId });
  }, [updateSubsidiaryMutation]);

  const subsidiaryById = useMemo(() => {
    if (!subsidiaries) return new Map<number, Subsidiary>();
    return new Map(subsidiaries.map(s => [s.id, s]));
  }, [subsidiaries]);

  // Memoize category lookup map for O(1) access
  const categoryById = useMemo(() => {
    if (!categories) return new Map();
    return new Map(categories.map(c => [c.id, c]));
  }, [categories]);

  // Memoize transaction lookup map for O(1) access
  const transactionById = useMemo(() => {
    if (!transactions) return new Map();
    return new Map(transactions.map(t => [t.id, t]));
  }, [transactions]);

  // Memoize suggested categories for each transaction
  const suggestedCategories = useMemo(() => {
    if (!transactions || !rules || !categories) return new Map();
    const suggestions = new Map<number, typeof categories[0] | null>();
    
    transactions.forEach(t => {
      const matchedRule = rules.find(r => 
        t.description.toLowerCase().includes(r.keyword.toLowerCase())
      );
      suggestions.set(t.id, matchedRule ? categoryById.get(matchedRule.categoryId) || null : null);
    });
    
    return suggestions;
  }, [transactions, rules, categories, categoryById]);

  const getSuggestedCategory = useCallback((transactionId: number) => {
    return suggestedCategories.get(transactionId) || null;
  }, [suggestedCategories]);

  // Memoize filtered and sorted transactions
  const filteredTransactions = useMemo(() => {
    if (!transactions) return [];
    
    let filtered = transactions.filter(t => 
      t.description.toLowerCase().includes(searchTerm.toLowerCase())
    );
    
    // Apply date filter
    if (dateFilter !== "all") {
      const now = new Date();
      let startDate: Date;
      
      switch (dateFilter) {
        case "custom":
          if (customDate) {
            filtered = filtered.filter(t => {
              const transactionDate = new Date(t.date);
              const year = transactionDate.getFullYear();
              const month = String(transactionDate.getMonth() + 1).padStart(2, "0");
              const day = String(transactionDate.getDate()).padStart(2, "0");
              return `${year}-${month}-${day}` === customDate;
            });
          }
          startDate = new Date(0);
          break;
        case "this-week":
          startDate = new Date(now);
          startDate.setDate(now.getDate() - now.getDay());
          startDate.setHours(0, 0, 0, 0);
          break;
        case "last-week":
          const lastWeekStart = new Date(now);
          lastWeekStart.setDate(now.getDate() - now.getDay() - 7);
          lastWeekStart.setHours(0, 0, 0, 0);
          const lastWeekEnd = new Date(now);
          lastWeekEnd.setDate(now.getDate() - now.getDay() - 1);
          lastWeekEnd.setHours(23, 59, 59, 999);
          filtered = filtered.filter(t => {
            const txDate = new Date(t.date);
            return txDate >= lastWeekStart && txDate <= lastWeekEnd;
          });
          startDate = new Date(0);
          break;
        case "this-month":
          startDate = new Date(now.getFullYear(), now.getMonth(), 1);
          break;
        case "last-month":
          startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
          const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
          filtered = filtered.filter(t => {
            const txDate = new Date(t.date);
            return txDate >= startDate && txDate <= endOfLastMonth;
          });
          break;
        case "this-year":
          startDate = new Date(now.getFullYear(), 0, 1);
          break;
        case "last-year":
          startDate = new Date(now.getFullYear() - 1, 0, 1);
          const endOfLastYear = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999);
          filtered = filtered.filter(t => {
            const txDate = new Date(t.date);
            return txDate >= startDate && txDate <= endOfLastYear;
          });
          break;
        case "last-30":
          startDate = new Date(now);
          startDate.setDate(now.getDate() - 30);
          break;
        case "last-90":
          startDate = new Date(now);
          startDate.setDate(now.getDate() - 90);
          break;
        default:
          startDate = new Date(0);
      }
      
      if (dateFilter !== "last-month" && dateFilter !== "last-week" && dateFilter !== "last-year" && dateFilter !== "custom") {
        filtered = filtered.filter(t => new Date(t.date) >= startDate);
      }
    }
    
    // Apply status filter
    if (statusFilter === "uncategorized") {
      filtered = filtered.filter(t => t.status === "uncategorized");
    } else if (statusFilter === "with-suggestions") {
      filtered = filtered.filter(t => 
        t.status === "uncategorized" && suggestedCategories.get(t.id) !== null
      );
    }

    // Apply category filter after the status filter so it composes with date,
    // search, and status rather than replacing those selections.
    if (categoryFilter !== "all") {
      const categoryId = Number(categoryFilter);
      filtered = filtered.filter(t => t.categoryId === categoryId);
    }

    if (subsidiaryFilter === "unassigned") {
      filtered = filtered.filter(t => t.subsidiaryId == null);
    } else if (subsidiaryFilter !== "all") {
      const subsidiaryId = Number(subsidiaryFilter);
      filtered = filtered.filter(t => t.subsidiaryId === subsidiaryId);
    }
    
    return filtered.sort((a, b) => {
      let aVal: any;
      let bVal: any;

      switch (sortField) {
        case "date":
          aVal = new Date(a.date).getTime();
          bVal = new Date(b.date).getTime();
          break;
        case "description":
          aVal = a.description.toLowerCase();
          bVal = b.description.toLowerCase();
          break;
        case "amount":
          aVal = Number(a.amount);
          bVal = Number(b.amount);
          break;
        case "category":
          aVal = a.categoryId || 0;
          bVal = b.categoryId || 0;
          break;
        case "subsidiary":
          aVal = a.subsidiaryId || 0;
          bVal = b.subsidiaryId || 0;
          break;
        case "status":
          aVal = a.status;
          bVal = b.status;
          break;
        default:
          return 0;
      }

      if (aVal < bVal) return sortDirection === "asc" ? -1 : 1;
      if (aVal > bVal) return sortDirection === "asc" ? 1 : -1;
      return 0;
    });
  }, [transactions, searchTerm, sortField, sortDirection, statusFilter, categoryFilter, subsidiaryFilter, dateFilter, customDate, suggestedCategories]);

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, categoryFilter, subsidiaryFilter, dateFilter, customDate, sortField, sortDirection]);

  // Paginated transactions
  const totalPages = Math.ceil(filteredTransactions.length / ITEMS_PER_PAGE);
  const paginatedTransactions = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredTransactions.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredTransactions, currentPage, ITEMS_PER_PAGE]);

  // Memoize summary statistics
  const { totalSpent, uncategorizedCount } = useMemo(() => {
    if (!transactions) return { totalSpent: 0, uncategorizedCount: 0 };
    
    let spent = 0;
    let uncategorized = 0;
    
    transactions.forEach(t => {
      const amount = Number(t.amount);
      if (amount < 0) spent += Math.abs(amount);
      if (t.status === "uncategorized") uncategorized++;
    });
    
    return { totalSpent: spent, uncategorizedCount: uncategorized };
  }, [transactions]);

  const batchUpdateMutation = useMutation({
    mutationFn: (categoryId: number) =>
      apiRequest("PATCH", "/api/transactions/batch/update", { ids: Array.from(selectedIds), categoryId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      setSelectedIds(new Set());
      setBatchCategoryId("");
      toast({ title: "Success", description: "Transactions updated" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update transactions", variant: "destructive" });
    },
  });

  const batchSubsidiaryMutation = useMutation({
    mutationFn: (subsidiaryId: number | null) =>
      apiRequest("PATCH", "/api/transactions/batch/subsidiary", { ids: Array.from(selectedIds), subsidiaryId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      setSelectedIds(new Set());
      setBatchSubsidiaryId("");
      toast({ title: "Success", description: "Subsidiaries updated" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update subsidiaries", variant: "destructive" });
    },
  });

  const batchDeleteMutation = useMutation({
    mutationFn: () =>
      apiRequest("DELETE", "/api/transactions/batch/delete", { ids: Array.from(selectedIds) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      setSelectedIds(new Set());
      setIsDeleteDialogOpen(false);
      toast({ title: "Success", description: "Transactions deleted" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete transactions", variant: "destructive" });
    },
  });

  const toggleSelection = useCallback((id: number) => {
    setSelectedIds(prev => {
      const newSelected = new Set(prev);
      if (newSelected.has(id)) {
        newSelected.delete(id);
      } else {
        newSelected.add(id);
      }
      return newSelected;
    });
  }, []);

  const onCheckedChange = useCallback((id: number, checked: boolean) => {
    setSelectedIds(prev => {
      const newSelected = new Set(prev);
      if (checked) {
        newSelected.add(id);
      } else {
        newSelected.delete(id);
      }
      return newSelected;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    const pageIds = paginatedTransactions.map(t => t.id);
    setSelectedIds(prev => {
      const allPageSelected = pageIds.every(id => prev.has(id));
      if (allPageSelected) {
        const newSet = new Set(prev);
        pageIds.forEach(id => newSet.delete(id));
        return newSet;
      } else {
        return new Set([...Array.from(prev), ...pageIds]);
      }
    });
  }, [paginatedTransactions]);

  const handleDeclineSuggestion = useCallback(() => {
    toast({
      title: "Suggestion Declined",
      description: "The suggested category was not applied.",
    });
  }, [toast]);

  const handleApplySelectedSuggestions = async () => {
    const suggestionsToApply: Array<{ id: number; categoryId: number }> = [];
    
    selectedIds.forEach(id => {
      const transaction = transactionById.get(id);
      if (transaction && transaction.status === "uncategorized") {
        const suggested = getSuggestedCategory(id);
        if (suggested) {
          suggestionsToApply.push({ id: transaction.id, categoryId: suggested.id });
        }
      }
    });

    if (suggestionsToApply.length === 0) {
      toast({
        title: "No suggestions",
        description: "None of the selected transactions have suggested categories.",
        variant: "destructive"
      });
      return;
    }

    setIsApplyingSuggestions(true);
    try {
      const results = await Promise.allSettled(suggestionsToApply.map(item => 
        apiRequest("PATCH", `/api/transactions/${item.id}`, { categoryId: item.categoryId })
      ));

      const successCount = results.filter(r => r.status === "fulfilled").length;
      const failedCount = results.filter(r => r.status === "rejected").length;

      queryClient.refetchQueries({ queryKey: [api.transactions.list.path] });
      setSelectedIds(new Set());
      
      if (failedCount === 0) {
        toast({
          title: "Success",
          description: `Applied suggestions to ${successCount} transactions.`,
        });
      } else if (successCount > 0) {
        toast({
          title: "Partial Success",
          description: `Applied ${successCount} suggestions. ${failedCount} failed.`,
          variant: "destructive"
        });
      } else {
        toast({
          title: "Error",
          description: `Failed to apply suggestions. Check that all categories exist in the database.`,
          variant: "destructive"
        });
      }
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.message || "Failed to apply suggestions.",
        variant: "destructive"
      });
    } finally {
      setIsApplyingSuggestions(false);
    }
  };

  const handleCsvUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    const formData = new FormData();
    formData.append("file", file);

    try {
      const response = await fetch("/api/transactions/upload-csv", {
        method: "POST",
        body: formData,
      });

      const data = await response.json();

      if (response.ok) {
        queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
        if (fileInputRef.current) fileInputRef.current.value = "";
        
        if (data.errors && data.errors.length > 0) {
          setUploadErrors(data.errors);
          toast({
            title: "CSV Import Partial",
            description: `Imported ${data.importedCount} transactions, ${data.skippedCount} failed`,
          });
        } else {
          toast({
            title: "CSV Import Success",
            description: `Imported ${data.importedCount} transactions`,
          });
        }
      } else {
        toast({
          variant: "destructive",
          title: "Import Failed",
          description: data.message || "Failed to import CSV",
        });
      }
    } catch (error) {
      console.error("Upload failed:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to upload CSV file",
      });
    } finally {
      setIsUploading(false);
    }
  };

  const handleSort = (field: "date" | "description" | "amount" | "category" | "subsidiary" | "status") => {
    if (sortField === field) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
  };

  const handleExportCsv = useCallback(() => {
    if (!filteredTransactions.length) {
      toast({
        title: "No data to export",
        description: "There are no transactions to export with the current filters.",
        variant: "destructive"
      });
      return;
    }

    // Use server-side export to avoid antivirus false positives
    window.location.href = "/api/transactions/export";

    toast({
      title: "Export Started",
      description: "Your CSV file is downloading."
    });
  }, [filteredTransactions, toast]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 p-8">
        <AlertCircle className="w-12 h-12 text-destructive" />
        <h2 className="text-xl font-semibold">Failed to load dashboard</h2>
        <p className="text-muted-foreground text-center max-w-md">
          {error instanceof Error ? error.message : "An unexpected error occurred"}
        </p>
        <Button onClick={() => window.location.reload()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      
      <main className="flex-1 ml-64 p-8">
        <header className="mb-8 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-3xl font-bold tracking-tight text-foreground">Dashboard</h2>
            <p className="text-muted-foreground mt-1">Overview of your financial activity.</p>
          </div>
          
          <div className="flex items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv"
              onChange={handleCsvUpload}
              className="hidden"
            />
            <Button
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="gap-2"
              data-testid="button-upload-csv"
            >
              {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              Upload CSV
            </Button>
            
            <Button
              variant="secondary"
              onClick={handleExportCsv}
              className="gap-2"
              data-testid="button-export-csv"
            >
              <Download className="w-4 h-4" />
              Export CSV
            </Button>
            
            <Button 
              variant="secondary" 
              onClick={() => autoCode()} 
              disabled={isAutoCoding}
              className="gap-2"
            >
              {isAutoCoding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              Auto-Code
            </Button>

            <Button
              variant="secondary"
              onClick={() => setIsFindDuplicatesOpen(true)}
              className="gap-2"
              data-testid="button-find-duplicates"
            >
              <Copy className="w-4 h-4" />
              Find Duplicates
            </Button>

            <Button
              variant="secondary"
              onClick={() => setIsFindTransfersOpen(true)}
              className="gap-2"
              data-testid="button-find-transfers"
            >
              <ArrowLeftRight className="w-4 h-4" />
              Find Transfers
            </Button>
            
            <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
              <DialogTrigger asChild>
                <Button className="gap-2 shadow-lg shadow-primary/20">
                  <Plus className="w-4 h-4" />
                  Add Transaction
                </Button>
              </DialogTrigger>
              <TransactionForm onClose={() => setIsDialogOpen(false)} />
            </Dialog>
          </div>
        </header>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3 mb-8">
          <StatsCard 
            title="Total Expenses" 
            value={`$${totalSpent.toLocaleString(undefined, { minimumFractionDigits: 2 })}`} 
            icon="dollar"
          />
          <StatsCard 
            title="Transactions" 
            value={transactions?.length || 0} 
            icon="activity"
          />
          <StatsCard 
            title="Uncategorized" 
            value={uncategorizedCount} 
            icon="activity"
            trend={uncategorizedCount > 0 ? "Action needed" : "All clean"}
            trendUp={uncategorizedCount === 0}
          />
        </div>

        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between flex-wrap gap-4">
            <div className="flex items-center gap-3">
              <h3 className="font-semibold text-lg">Recent Transactions</h3>
              {selectedIds.size > 0 && (
                <span className="text-sm text-muted-foreground">({selectedIds.size} selected)</span>
              )}
            </div>
            {selectedIds.size > 0 && (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleApplySelectedSuggestions}
                  disabled={isApplyingSuggestions}
                  className="gap-2 text-emerald-600 border-emerald-200 hover:bg-emerald-50"
                  data-testid="button-apply-suggestions"
                >
                  {isApplyingSuggestions ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  Accept Suggestions
                </Button>
                <div className="h-4 w-px bg-border mx-1" />
                <Select value={batchCategoryId} onValueChange={setBatchCategoryId}>
                  <SelectTrigger className="w-40">
                    <SelectValue placeholder="Select category..." />
                  </SelectTrigger>
                  <SelectContent>
                    {categories?.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  onClick={() => batchUpdateMutation.mutate(parseInt(batchCategoryId))}
                  disabled={!batchCategoryId || batchUpdateMutation.isPending}
                  data-testid="button-batch-update-category"
                >
                  Update
                </Button>
                <div className="h-4 w-px bg-border mx-1" />
                <Select value={batchSubsidiaryId} onValueChange={setBatchSubsidiaryId}>
                  <SelectTrigger className="w-44">
                    <SelectValue placeholder="Select subsidiary..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No Subsidiary</SelectItem>
                    {subsidiaries?.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  onClick={() => batchSubsidiaryMutation.mutate(batchSubsidiaryId === "none" ? null : parseInt(batchSubsidiaryId))}
                  disabled={!batchSubsidiaryId || batchSubsidiaryMutation.isPending}
                  data-testid="button-batch-update-subsidiary"
                >
                  Set
                </Button>
                <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
                  <AlertDialogTrigger asChild>
                    <Button
                      size="sm"
                      variant="destructive"
                      data-testid="button-batch-delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete {selectedIds.size} transactions?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This action cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <div className="flex gap-2 justify-end">
                      <Button 
                        variant="secondary" 
                        onClick={() => setIsDeleteDialogOpen(false)}
                      >
                        Cancel
                      </Button>
                      <Button 
                        variant="destructive"
                        onClick={() => batchDeleteMutation.mutate()}
                        disabled={batchDeleteMutation.isPending}
                      >
                        Delete
                      </Button>
                    </div>
                  </AlertDialogContent>
                </AlertDialog>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedIds(new Set())}
                  data-testid="button-clear-selection"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            )}
            <div className="relative w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search description..."
                className="pl-9"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                data-testid="input-search"
              />
            </div>
            <Select value={statusFilter} onValueChange={(val) => setStatusFilter(val as typeof statusFilter)}>
              <SelectTrigger className="w-[180px]" data-testid="select-filter-status">
                <SelectValue placeholder="Filter by status..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="uncategorized">Uncategorized Only</SelectItem>
                <SelectItem value="with-suggestions">With Suggestions</SelectItem>
              </SelectContent>
            </Select>
            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger className="w-[200px]" data-testid="select-filter-category">
                <SelectValue placeholder="Filter by category..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categories?.map((category) => (
                  <SelectItem key={category.id} value={String(category.id)}>
                    {category.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={subsidiaryFilter} onValueChange={setSubsidiaryFilter}>
              <SelectTrigger className="w-[200px]" data-testid="select-filter-subsidiary">
                <SelectValue placeholder="Filter by subsidiary..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Subsidiaries</SelectItem>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {subsidiaries?.map((subsidiary) => (
                  <SelectItem key={subsidiary.id} value={String(subsidiary.id)}>
                    {subsidiary.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={dateFilter} onValueChange={(val) => setDateFilter(val as typeof dateFilter)}>
              <SelectTrigger className="w-[150px]" data-testid="select-filter-date">
                <SelectValue placeholder="Filter by date..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Time</SelectItem>
                <SelectItem value="this-week">This Week</SelectItem>
                <SelectItem value="last-week">Last Week</SelectItem>
                <SelectItem value="this-month">This Month</SelectItem>
                <SelectItem value="last-month">Last Month</SelectItem>
                <SelectItem value="this-year">This Year</SelectItem>
                <SelectItem value="last-year">Last Year</SelectItem>
                <SelectItem value="last-30">Last 30 Days</SelectItem>
                <SelectItem value="last-90">Last 90 Days</SelectItem>
                <SelectItem value="custom">Custom Date</SelectItem>
              </SelectContent>
            </Select>
            {dateFilter === "custom" && (
              <Input
                type="date"
                value={customDate}
                onChange={(event) => setCustomDate(event.target.value)}
                className="w-[160px]"
                aria-label="Custom transaction date"
                data-testid="input-filter-custom-date"
              />
            )}
          </div>
          
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[50px]">
                  <Checkbox
                    checked={paginatedTransactions.length > 0 && paginatedTransactions.every(t => selectedIds.has(t.id))}
                    onCheckedChange={toggleSelectAll}
                    data-testid="checkbox-select-all"
                  />
                </TableHead>
                <TableHead 
                  className="w-[150px] cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("date")}
                  data-testid="header-date"
                >
                  <div className="flex items-center gap-2">
                    Date
                    {sortField === "date" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
                <TableHead 
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("description")}
                  data-testid="header-description"
                >
                  <div className="flex items-center gap-2">
                    Description
                    {sortField === "description" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
                <TableHead 
                  className="w-[150px] cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("amount")}
                  data-testid="header-amount"
                >
                  <div className="flex items-center gap-2">
                    Amount
                    {sortField === "amount" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
                <TableHead 
                  className="w-[200px] cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("category")}
                  data-testid="header-category"
                >
                  <div className="flex items-center gap-2">
                    Category
                    {sortField === "category" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
                <TableHead 
                  className="w-[200px] cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("subsidiary")}
                  data-testid="header-subsidiary"
                >
                  <div className="flex items-center gap-2">
                    Subsidiary
                    {sortField === "subsidiary" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
                <TableHead className="w-[200px]">Suggested</TableHead>
                <TableHead 
                  className="w-[120px] cursor-pointer hover:bg-muted/50"
                  onClick={() => handleSort("status")}
                  data-testid="header-status"
                >
                  <div className="flex items-center gap-2">
                    Status
                    {sortField === "status" && (
                      sortDirection === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                    )}
                  </div>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedTransactions.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                    No transactions found.
                  </TableCell>
                </TableRow>
              ) : (
                paginatedTransactions.map((t) => (
                  <TransactionRow
                    key={t.id}
                    transaction={t}
                    isSelected={selectedIds.has(t.id)}
                    categories={categories}
                    subsidiaries={subsidiaries}
                    suggestedCategory={getSuggestedCategory(t.id)}
                    onToggle={toggleSelection}
                    onCheckedChange={onCheckedChange}
                    onUpdateCategory={updateTransaction}
                    onUpdateSubsidiary={handleUpdateSubsidiary}
                    onDeclineSuggestion={handleDeclineSuggestion}
                  />
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-border">
            <div className="text-sm text-muted-foreground">
              Showing {((currentPage - 1) * ITEMS_PER_PAGE) + 1} to {Math.min(currentPage * ITEMS_PER_PAGE, filteredTransactions.length)} of {filteredTransactions.length} transactions
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                data-testid="button-prev-page"
              >
                <ChevronLeft className="w-4 h-4" />
                Previous
              </Button>
              <span className="text-sm text-muted-foreground px-2">
                Page {currentPage} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                data-testid="button-next-page"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}
      </main>

      {uploadErrors && (
        <AlertDialog open={!!uploadErrors} onOpenChange={() => setUploadErrors(null)}>
          <AlertDialogContent className="max-w-2xl">
            <AlertDialogHeader>
              <AlertDialogTitle>CSV Import Failed Rows</AlertDialogTitle>
              <AlertDialogDescription>
                {uploadErrors.length} row{uploadErrors.length !== 1 ? 's' : ''} could not be imported. Review the errors below:
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ScrollArea className="max-h-96 rounded-lg border border-border">
              <div className="p-4 space-y-3">
                {uploadErrors.map((error, idx) => (
                  <div key={idx} className="p-3 bg-destructive/5 rounded-lg border border-destructive/20">
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <p className="text-sm font-semibold text-foreground">Row {error.row}</p>
                        <p className="text-xs text-muted-foreground mt-1">Description: {error.description}</p>
                        <p className="text-xs text-destructive mt-2 font-mono">{error.reason}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
            <AlertDialogAction onClick={() => setUploadErrors(null)}>
              Close
            </AlertDialogAction>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <FindDuplicatesDialog
        open={isFindDuplicatesOpen}
        onOpenChange={setIsFindDuplicatesOpen}
      />

      <FindTransfersDialog
        open={isFindTransfersOpen}
        onOpenChange={setIsFindTransfersOpen}
      />
    </div>
  );
}
