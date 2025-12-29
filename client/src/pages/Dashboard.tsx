import { useState, useRef } from "react";
import { format } from "date-fns";
import { 
  Plus, 
  Search, 
  Wand2, 
  Loader2, 
  AlertCircle,
  Upload
} from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { StatsCard } from "@/components/StatsCard";
import { TransactionForm } from "@/components/TransactionForm";
import { useTransactions, useUpdateTransaction, useAutoCodeTransactions } from "@/hooks/use-transactions";
import { useCategories } from "@/hooks/use-categories";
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
} from "@/components/ui/alert-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";

export default function Dashboard() {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<Array<{ row: number; description: string; reason: string }> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  
  const { data: transactions, isLoading, error } = useTransactions();
  const { data: categories } = useCategories();
  const { mutate: updateTransaction } = useUpdateTransaction();
  const { mutate: autoCode, isPending: isAutoCoding } = useAutoCodeTransactions();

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

  const filteredTransactions = transactions?.filter(t => 
    t.description.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Only count outflows (negative amounts) for total expenses
  const totalSpent = transactions?.reduce((sum, t) => {
    const amount = Number(t.amount);
    return amount < 0 ? sum + Math.abs(amount) : sum;
  }, 0) || 0;
  const uncategorizedCount = transactions?.filter(t => t.status === "uncategorized").length || 0;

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
        <h2 className="text-xl font-semibold">Failed to load dashboard</h2>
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
            >
              {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              Upload CSV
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
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h3 className="font-semibold text-lg">Recent Transactions</h3>
            <div className="relative w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search description..."
                className="pl-9"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>
          
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[150px]">Date</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="w-[150px]">Amount</TableHead>
                <TableHead className="w-[200px]">Category</TableHead>
                <TableHead className="w-[120px]">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTransactions?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    No transactions found.
                  </TableCell>
                </TableRow>
              ) : (
                filteredTransactions?.map((t) => (
                  <TableRow key={t.id} className="group">
                    <TableCell className="font-mono text-muted-foreground">
                      {format(new Date(t.date), "MMM d, yyyy")}
                    </TableCell>
                    <TableCell className="font-medium text-foreground">
                      {t.description}
                    </TableCell>
                    <TableCell className="font-mono font-medium">
                      ${Number(t.amount).toFixed(2)}
                    </TableCell>
                    <TableCell>
                      <Select
                        defaultValue={t.categoryId?.toString()}
                        onValueChange={(val) => updateTransaction({ id: t.id, categoryId: parseInt(val) })}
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
                    <TableCell>
                      <Badge 
                        variant={t.status === "categorized" ? "default" : "secondary"}
                        className={t.status === "uncategorized" ? "bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200" : "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200 shadow-none"}
                      >
                        {t.status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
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
    </div>
  );
}
