import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Upload, FileSpreadsheet, Loader2 } from "lucide-react";
import type { Category, PnlRowMapping } from "@shared/schema";

const IGNORE_VALUE = "__ignore__";

type ParsedRow = { label: string; values: Record<string, number>; category?: string | null; categoryId?: number | null };
type ParseResult = { sheetNames: string[]; sheet: string; months: string[]; hasCategoryColumn?: boolean; rows: ParsedRow[] };

const normalizeLabel = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

const monthLabel = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
};

export function PnlImportDialog({
  open,
  onOpenChange,
  categories,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: Category[];
}) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParseResult | null>(null);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");

  const { data: savedMappings = [] } = useQuery<PnlRowMapping[]>({
    queryKey: ["/api/pnl-mappings"],
    enabled: open,
  });

  const parseMutation = useMutation({
    mutationFn: async ({ f, sheet }: { f: File; sheet?: string }) => {
      const fd = new FormData();
      fd.append("file", f);
      if (sheet) fd.append("sheet", sheet);
      const res = await fetch("/api/pnl-import/parse", { method: "POST", body: fd, credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || "Failed to parse file");
      }
      return (await res.json()) as ParseResult;
    },
    onSuccess: async (data) => {
      setParsed(data);
      // Prefill: saved mapping first, then exact category-name match.
      // Fetch mappings fresh so we never race the initial query load.
      let mappings = savedMappings;
      try {
        mappings = await queryClient.fetchQuery<PnlRowMapping[]>({ queryKey: ["/api/pnl-mappings"] });
      } catch {
        // fall back to whatever the query already had
      }
      const mapByLabel = new Map<string, number | null>();
      mappings.forEach((m) => mapByLabel.set(m.rowLabel, m.categoryId));
      const catByName = new Map<string, number>();
      categories.forEach((c) => catByName.set(normalizeLabel(c.name), c.id));
      // Prefill defaults, but NEVER overwrite a choice the user already made
      // in this dialog (e.g. after switching sheets or re-picking the file).
      setAssignments((prev) => {
        const next: Record<string, string> = {};
        data.rows.forEach((r) => {
          const key = normalizeLabel(r.label);
          if (prev[key] !== undefined) {
            next[key] = prev[key];
          } else if (r.categoryId != null) {
            // The file's own Category column is the strongest signal
            next[key] = String(r.categoryId);
          } else if (data.hasCategoryColumn && !r.category) {
            // File has a Category column and this row is blank there:
            // treat it as intentionally excluded (likely a subtotal).
            // Saved mappings must not resurrect it and double count.
            next[key] = IGNORE_VALUE;
          } else if (mapByLabel.has(key)) {
            const cid = mapByLabel.get(key);
            next[key] = cid == null ? IGNORE_VALUE : String(cid);
          } else if (catByName.has(key)) {
            next[key] = String(catByName.get(key));
          } else {
            next[key] = IGNORE_VALUE;
          }
        });
        return next;
      });
    },
    onError: (err: any) => {
      toast({ title: "Could not read the Excel file", description: err.message, variant: "destructive" });
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!parsed) throw new Error("Nothing to import");
      const mappings = parsed.rows.map((r) => {
        const v = assignments[normalizeLabel(r.label)];
        return { rowLabel: r.label, categoryId: v && v !== IGNORE_VALUE ? Number(v) : null };
      });
      const res = await apiRequest("POST", "/api/pnl-import/apply", {
        mappings,
        rows: parsed.rows,
        months: parsed.months,
      });
      return res.json();
    },
    onSuccess: (data: { saved: number; months: string[] }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/pnl-entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/pnl-mappings"] });
      toast({
        title: "P&L imported",
        description: `Updated ${data.saved} month/category amounts. Your row assignments were saved for next time.`,
      });
      onOpenChange(false);
      reset();
    },
    onError: (err: any) => {
      toast({ title: "Import failed", description: err.message, variant: "destructive" });
    },
  });

  const reset = () => {
    setFile(null);
    setParsed(null);
    setAssignments({});
    setSearch("");
    if (fileRef.current) fileRef.current.value = "";
  };

  const mappedCount = useMemo(
    () => (parsed ? parsed.rows.filter((r) => assignments[normalizeLabel(r.label)] !== IGNORE_VALUE).length : 0),
    [parsed, assignments],
  );

  // Preview: per-category totals per month based on the current assignments
  const previewTotals = useMemo(() => {
    if (!parsed) return [];
    const totals = new Map<number, Record<string, number>>();
    for (const r of parsed.rows) {
      const v = assignments[normalizeLabel(r.label)];
      if (!v || v === IGNORE_VALUE) continue;
      const cid = Number(v);
      const bucket = totals.get(cid) ?? {};
      for (const m of parsed.months) {
        const val = r.values[m];
        if (typeof val === "number" && val !== 0) bucket[m] = (bucket[m] ?? 0) + val;
      }
      totals.set(cid, bucket);
    }
    const catName = new Map(categories.map((c) => [c.id, c.name]));
    return Array.from(totals.entries())
      .map(([cid, byMonth]) => ({ categoryId: cid, categoryName: catName.get(cid) ?? `Category ${cid}`, byMonth }))
      .sort((a, b) => a.categoryName.localeCompare(b.categoryName));
  }, [parsed, assignments, categories]);

  const visibleRows = useMemo(() => {
    if (!parsed) return [];
    const q = search.trim().toLowerCase();
    if (!q) return parsed.rows;
    return parsed.rows.filter((r) => r.label.toLowerCase().includes(q));
  }, [parsed, search]);

  const fmt = (n: number) =>
    `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import P&L from Excel</DialogTitle>
          <DialogDescription>
            Upload your monthly P&L report. If the sheet has a "Category" column, every line with a category listed is
            picked up automatically and lines without one are ignored. You can still adjust any line here — the app
            remembers your choices for next time.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-3 flex-wrap">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            data-testid="input-pnl-file"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f) parseMutation.mutate({ f });
            }}
          />
          <Button variant="outline" onClick={() => fileRef.current?.click()} data-testid="button-pnl-choose-file">
            <Upload className="w-4 h-4 mr-2" />
            {file ? "Choose a different file" : "Choose Excel file"}
          </Button>
          {file && (
            <span className="text-sm text-muted-foreground flex items-center gap-1">
              <FileSpreadsheet className="w-4 h-4" /> {file.name}
            </span>
          )}
          {parsed && parsed.sheetNames.length > 1 && file && (
            <Select value={parsed.sheet} onValueChange={(sheet) => parseMutation.mutate({ f: file, sheet })}>
              <SelectTrigger className="w-[140px]" data-testid="select-pnl-sheet">
                <SelectValue placeholder="Sheet" />
              </SelectTrigger>
              <SelectContent>
                {parsed.sheetNames.map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {parseMutation.isPending && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
        </div>

        {parsed && (
          <>
            <div className="text-sm text-muted-foreground">
              Found <span className="font-medium text-foreground">{parsed.rows.length}</span> report lines and months{" "}
              <span className="font-medium text-foreground">{parsed.months.map(monthLabel).join(", ")}</span>.{" "}
              <span className="font-medium text-foreground">{mappedCount}</span> lines assigned to a category; the rest are ignored.
            </div>

            <Input
              placeholder="Search report lines..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="max-w-xs"
              data-testid="input-pnl-search"
            />

            <div className="border rounded-md max-h-[320px] overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>P&L report line</TableHead>
                    <TableHead className="text-right">Latest month</TableHead>
                    <TableHead className="w-[240px]">Import into category</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleRows.map((r) => {
                    const key = normalizeLabel(r.label);
                    const lastMonthWithData = [...parsed.months].reverse().find((m) => (r.values[m] ?? 0) !== 0);
                    return (
                      <TableRow key={key} data-testid={`row-pnl-line-${key.replace(/\W+/g, "-")}`}>
                        <TableCell className="text-sm">
                          {r.label}
                          {r.category && r.categoryId == null && (
                            <div className="text-xs text-amber-600 dark:text-amber-500">
                              File says "{r.category}" — no matching category, pick one
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm text-muted-foreground">
                          {lastMonthWithData ? `${fmt(r.values[lastMonthWithData])} (${monthLabel(lastMonthWithData)})` : "—"}
                        </TableCell>
                        <TableCell>
                          <Select
                            value={assignments[key] ?? IGNORE_VALUE}
                            onValueChange={(v) => setAssignments((prev) => ({ ...prev, [key]: v }))}
                          >
                            <SelectTrigger className="h-8" data-testid={`select-pnl-category-${key.replace(/\W+/g, "-")}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={IGNORE_VALUE}>Ignore</SelectItem>
                              {categories.map((c) => (
                                <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {previewTotals.length > 0 && (
              <div>
                <div className="text-sm font-medium mb-2">What will be saved (per category, per month)</div>
                <div className="border rounded-md max-h-[220px] overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Category</TableHead>
                        {parsed.months.map((m) => (
                          <TableHead key={m} className="text-right">{monthLabel(m)}</TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {previewTotals.map((t) => (
                        <TableRow key={t.categoryId} data-testid={`row-pnl-preview-${t.categoryId}`}>
                          <TableCell className="text-sm">{t.categoryName}</TableCell>
                          {parsed.months.map((m) => (
                            <TableCell key={m} className="text-right font-mono text-sm">
                              {t.byMonth[m] != null && t.byMonth[m] !== 0 ? fmt(Math.abs(t.byMonth[m])) : "—"}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <p className="text-xs text-muted-foreground mt-2">
                  Amounts are saved as positive totals (the app knows which categories are income vs expense).
                  Importing replaces all previously saved P&L amounts (including manual entries) for the months in this report.
                </p>
              </div>
            )}
          </>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-pnl-cancel">Cancel</Button>
          <Button
            onClick={() => applyMutation.mutate()}
            disabled={!parsed || mappedCount === 0 || applyMutation.isPending}
            data-testid="button-pnl-apply"
          >
            {applyMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Import P&L amounts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
