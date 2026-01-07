import { useState, useMemo } from "react";
import { format, startOfWeek, endOfWeek, eachDayOfInterval, subWeeks, isAfter } from "date-fns";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { Sidebar } from "@/components/Sidebar";
import { useTransactions } from "@/hooks/use-transactions";
import { useCategories } from "@/hooks/use-categories";
import { Loader2, AlertCircle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export default function Analytics() {
  const { data: transactions, isLoading, error } = useTransactions();
  const { data: categories } = useCategories();
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");

  const filteredTransactions = useMemo(() => {
    if (!transactions) return [];
    
    return transactions.filter((t) => {
      const tDate = new Date(t.date);
      if (startDate && tDate < new Date(startDate)) return false;
      if (endDate && tDate > new Date(endDate)) return false;
      // Exclude transactions categorized as "internal"
      const categoryName = categories?.find(c => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName === "internal") return false;
      return true;
    });
  }, [transactions, startDate, endDate, categories]);

  const weeklyData = useMemo(() => {
    if (!filteredTransactions) return { weekly: [], categoryBreakdown: [], incomeBreakdown: [], totalOutflow: 0, totalInflow: 0, transactionCount: 0, netFlow: 0, trailing4WeeksInflow: 0, trailing4WeeksOutflow: 0, trailing4WeeksNet: 0 };

    // Group by week - separating inflows and outflows
    const weekMap = new Map<string, { inflow: number; outflow: number; count: number; date: Date }>();

    filteredTransactions.forEach((t) => {
      const weekStart = startOfWeek(new Date(t.date));
      const weekLabel = format(weekStart, "MMM dd");
      
      if (!weekMap.has(weekLabel)) {
        weekMap.set(weekLabel, { inflow: 0, outflow: 0, count: 0, date: weekStart });
      }
      
      const week = weekMap.get(weekLabel)!;
      const amount = Number(t.amount);
      // Determine inflow/outflow based on amount sign: positive = inflow, negative = outflow
      const isInflow = amount >= 0;
      
      if (isInflow) {
        week.inflow += Math.abs(amount);
      } else {
        week.outflow += Math.abs(amount);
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
      }));

    // Category breakdown (only outflows - exclude positive/inflow amounts)
    const categoryMap = new Map<string, number>();
    filteredTransactions.forEach((t) => {
      const amount = Number(t.amount);
      // Only include outflows: amount is negative
      if (amount < 0) {
        const category = categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized";
        categoryMap.set(category, (categoryMap.get(category) || 0) + Math.abs(amount));
      }
    });

    const categoryBreakdown = Array.from(categoryMap.entries())
      .map(([name, value]) => ({
        name,
        value: parseFloat(value.toFixed(2)),
      }))
      .sort((a, b) => b.value - a.value);

    // Income category breakdown (only inflows - positive amounts)
    const incomeCategoryMap = new Map<string, number>();
    filteredTransactions.forEach((t) => {
      const amount = Number(t.amount);
      // Only include inflows: amount is positive
      if (amount >= 0) {
        const category = categories?.find(c => c.id === t.categoryId)?.name || "Uncategorized";
        incomeCategoryMap.set(category, (incomeCategoryMap.get(category) || 0) + Math.abs(amount));
      }
    });

    const incomeBreakdown = Array.from(incomeCategoryMap.entries())
      .map(([name, value]) => ({
        name,
        value: parseFloat(value.toFixed(2)),
      }))
      .sort((a, b) => b.value - a.value);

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

    // Calculate trailing 4 weeks (from all transactions, not just filtered, but excluding internal)
    const fourWeeksAgo = subWeeks(new Date(), 4);
    const trailing4WeeksTransactions = (transactions || []).filter(t => {
      const tDate = new Date(t.date);
      if (!isAfter(tDate, fourWeeksAgo)) return false;
      // Exclude transactions categorized as "internal"
      const categoryName = categories?.find(c => c.id === t.categoryId)?.name?.toLowerCase();
      if (categoryName === "internal") return false;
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
      totalOutflow: parseFloat(totalOutflow.toFixed(2)),
      totalInflow: parseFloat(totalInflow.toFixed(2)),
      netFlow: parseFloat(netFlow.toFixed(2)),
      transactionCount: filteredTransactions.length,
      trailing4WeeksInflow: parseFloat(trailing4WeeksInflow.toFixed(2)),
      trailing4WeeksOutflow: parseFloat(trailing4WeeksOutflow.toFixed(2)),
      trailing4WeeksNet: parseFloat(trailing4WeeksNet.toFixed(2)),
    };
  }, [filteredTransactions, categories, transactions]);

  const handleReset = () => {
    setStartDate("");
    setEndDate("");
  };

  const colors = ["#3b82f6", "#ef4444", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4", "#f97316"];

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
          
          <div className="mt-6 flex flex-col sm:flex-row gap-4 items-start sm:items-end">
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">Start Date</label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-40"
                data-testid="input-start-date"
              />
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-foreground">End Date</label>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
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
          </div>
        </header>

        <div className="grid gap-6 mb-8">
          <Card className="p-6">
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-foreground mb-2">Trailing 4 Weeks Report</h3>
              <p className="text-sm text-muted-foreground">Inflows and outflows for the past 4 weeks</p>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Inflow</p>
                <p className="text-2xl font-bold text-foreground mt-1">${weeklyData.trailing4WeeksInflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Total Outflow</p>
                <p className="text-2xl font-bold text-destructive mt-1">${weeklyData.trailing4WeeksOutflow.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
              </div>
              <div className="p-4 bg-secondary/30 rounded-lg">
                <p className="text-sm text-muted-foreground">Net Flow</p>
                <p className={`text-2xl font-bold mt-1 ${weeklyData.trailing4WeeksNet >= 0 ? "text-foreground" : "text-destructive"}`}>
                  ${weeklyData.trailing4WeeksNet.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
              </div>
            </div>
          </Card>

          <Card className="p-6">
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-foreground mb-2">Weekly Inflows & Outflows</h3>
              <p className="text-sm text-muted-foreground">Income and spending by week</p>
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
                <Bar dataKey="inflow" fill="hsl(var(--muted-foreground))" name="Inflow ($)" />
                <Bar dataKey="outflow" fill="hsl(var(--destructive))" name="Outflow ($)" />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <div className="grid gap-6 md:grid-cols-2">
            <Card className="p-6">
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-foreground mb-2">Spending by Category</h3>
                <p className="text-sm text-muted-foreground">Distribution of expenses</p>
              </div>
              <ResponsiveContainer width="100%" height={350}>
                <PieChart>
                  <Pie
                    data={weeklyData.categoryBreakdown}
                    cx="50%"
                    cy="40%"
                    outerRadius={80}
                    fill="#8884d8"
                    dataKey="value"
                    nameKey="name"
                  >
                    {weeklyData.categoryBreakdown.map((_, index) => (
                      <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => `$${Number(value).toFixed(2)}`} />
                  <Legend 
                    layout="horizontal"
                    verticalAlign="bottom"
                    align="center"
                    wrapperStyle={{ paddingTop: "20px" }}
                    payload={(() => {
                      const total = weeklyData.categoryBreakdown.reduce((sum, item) => sum + item.value, 0);
                      return weeklyData.categoryBreakdown
                        .filter(item => total > 0 && (item.value / total) * 100 >= 20)
                        .map((item, index) => ({
                          value: `${item.name} (${((item.value / total) * 100).toFixed(1)}%)`,
                          type: "square" as const,
                          color: colors[weeklyData.categoryBreakdown.findIndex(c => c.name === item.name) % colors.length],
                        }));
                    })()}
                    formatter={(value) => <span style={{ color: "hsl(var(--foreground))" }}>{value}</span>}
                  />
                </PieChart>
              </ResponsiveContainer>
            </Card>

            <Card className="p-6">
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-foreground mb-2">Income by Category</h3>
                <p className="text-sm text-muted-foreground">Distribution of income</p>
              </div>
              <ResponsiveContainer width="100%" height={350}>
                <PieChart>
                  <Pie
                    data={weeklyData.incomeBreakdown}
                    cx="50%"
                    cy="40%"
                    outerRadius={80}
                    fill="#8884d8"
                    dataKey="value"
                    nameKey="name"
                  >
                    {weeklyData.incomeBreakdown.map((_, index) => (
                      <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => `$${Number(value).toFixed(2)}`} />
                  <Legend 
                    layout="horizontal"
                    verticalAlign="bottom"
                    align="center"
                    wrapperStyle={{ paddingTop: "20px" }}
                    payload={(() => {
                      const total = weeklyData.incomeBreakdown.reduce((sum, item) => sum + item.value, 0);
                      return weeklyData.incomeBreakdown
                        .filter(item => total > 0 && (item.value / total) * 100 >= 20)
                        .map((item, index) => ({
                          value: `${item.name} (${((item.value / total) * 100).toFixed(1)}%)`,
                          type: "square" as const,
                          color: colors[weeklyData.incomeBreakdown.findIndex(c => c.name === item.name) % colors.length],
                        }));
                    })()}
                    formatter={(value) => <span style={{ color: "hsl(var(--foreground))" }}>{value}</span>}
                  />
                </PieChart>
              </ResponsiveContainer>
            </Card>
          </div>

          <Card className="p-6">
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-foreground mb-2">Spending by Category</h3>
              <p className="text-sm text-muted-foreground">Total expenses per category</p>
            </div>
            <ResponsiveContainer width="100%" height={400}>
              <BarChart data={weeklyData.categoryBreakdown} layout="horizontal">
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis 
                  dataKey="name" 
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
                <Tooltip 
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                  }}
                  formatter={(value) => [`$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Amount"]}
                />
                <Bar dataKey="value" fill="hsl(var(--destructive))" name="Spending ($)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card className="p-6">
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-foreground mb-2">Income by Category</h3>
              <p className="text-sm text-muted-foreground">Total income per category</p>
            </div>
            <ResponsiveContainer width="100%" height={400}>
              <BarChart data={weeklyData.incomeBreakdown} layout="horizontal">
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis 
                  dataKey="name" 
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
                <Tooltip 
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                  }}
                  formatter={(value) => [`$${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Amount"]}
                />
                <Bar dataKey="value" fill="hsl(var(--muted-foreground))" name="Income ($)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <div className="grid gap-6 md:grid-cols-1 mt-6">
            <Card className="p-6">
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-foreground mb-2">Summary</h3>
              </div>
              <div className="space-y-4">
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
                  <p className="text-sm text-muted-foreground">Total Transactions</p>
                  <p className="text-2xl font-bold text-foreground mt-1">{weeklyData.transactionCount}</p>
                </div>
              </div>
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
