import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { format, addWeeks, startOfWeek, subWeeks } from "date-fns";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, BarChart, Bar, ReferenceLine } from "recharts";
import { Plus, Trash2, TrendingUp, DollarSign, Calendar, Settings, ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import type { CashForecast, CashForecastAdjustment, Transaction, Category } from "@shared/schema";
import { api } from "@shared/routes";

export default function Forecast() {
  const { toast } = useToast();
  const [selectedForecastId, setSelectedForecastId] = useState<number | null>(null);
  const [showNewForecast, setShowNewForecast] = useState(false);
  const [showNewAdjustment, setShowNewAdjustment] = useState(false);
  const [newForecastName, setNewForecastName] = useState("");
  const [newOpeningBalance, setNewOpeningBalance] = useState("");
  const [newHorizonWeeks, setNewHorizonWeeks] = useState("12");
  const [newLookbackWeeks, setNewLookbackWeeks] = useState("12");
  const [adjLabel, setAdjLabel] = useState("");
  const [adjAmount, setAdjAmount] = useState("");
  const [adjDate, setAdjDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [adjRecurrence, setAdjRecurrence] = useState("once");
  const [adjRecurrenceCount, setAdjRecurrenceCount] = useState("1");

  const { data: forecasts = [] } = useQuery<CashForecast[]>({
    queryKey: ["/api/forecasts"],
  });

  const { data: transactions = [] } = useQuery<Transaction[]>({
    queryKey: [api.transactions.list.path],
  });

  const { data: categories = [] } = useQuery<Category[]>({
    queryKey: [api.categories.list.path],
  });

  const selectedForecast = forecasts.find(f => f.id === selectedForecastId);

  const { data: adjustments = [] } = useQuery<CashForecastAdjustment[]>({
    queryKey: [`/api/forecasts/${selectedForecastId}/adjustments`],
    enabled: !!selectedForecastId,
  });

  useEffect(() => {
    if (forecasts.length > 0 && selectedForecastId === null) {
      setSelectedForecastId(forecasts[0].id);
    }
  }, [forecasts, selectedForecastId]);

  const createForecastMutation = useMutation({
    mutationFn: async (data: { name: string; openingBalance: string; horizonWeeks: number; lookbackWeeks: number; startDate: string }) => {
      const res = await apiRequest("POST", "/api/forecasts", data);
      return res.json();
    },
    onSuccess: (newForecast: CashForecast) => {
      queryClient.invalidateQueries({ queryKey: ["/api/forecasts"] });
      setSelectedForecastId(newForecast.id);
      setShowNewForecast(false);
      setNewForecastName("");
      setNewOpeningBalance("");
      toast({ title: "Forecast created successfully" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to create forecast", description: error.message, variant: "destructive" });
    },
  });

  const deleteForecastMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/forecasts/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/forecasts"] });
      setSelectedForecastId(null);
      toast({ title: "Forecast deleted" });
    },
  });

  const createAdjustmentMutation = useMutation({
    mutationFn: async (data: { forecastId: number; label: string; amount: string; effectiveDate: string; recurrence: string; recurrenceCount: number }) => {
      return apiRequest("POST", `/api/forecasts/${data.forecastId}/adjustments`, data);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [`/api/forecasts/${variables.forecastId}/adjustments`] });
      setShowNewAdjustment(false);
      setAdjLabel("");
      setAdjAmount("");
      toast({ title: "Adjustment added" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to add adjustment", description: error.message, variant: "destructive" });
    },
  });

  const deleteAdjustmentMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/forecasts/adjustments/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/forecasts/${selectedForecastId}/adjustments`] });
      toast({ title: "Adjustment deleted" });
    },
  });

  const projectionData = useMemo(() => {
    if (!selectedForecast || !transactions.length) return [];

    const horizonWeeks = selectedForecast.horizonWeeks || 12;
    const lookbackWeeks = selectedForecast.lookbackWeeks || 12;
    const openingBalance = Number(selectedForecast.openingBalance) || 0;
    const startDate = new Date(selectedForecast.startDate);

    const lookbackStart = subWeeks(startDate, lookbackWeeks);
    const internalCategoryId = categories.find(c => c.name.toLowerCase() === "internal")?.id;

    const historicalWeeklyFlows = new Map<string, { inflow: number; outflow: number }>();
    
    transactions.forEach(t => {
      const tDate = new Date(t.date);
      if (tDate < lookbackStart || tDate > startDate) return;
      if (t.categoryId === internalCategoryId) return;

      const weekStart = startOfWeek(tDate);
      const weekKey = format(weekStart, "yyyy-MM-dd");
      
      if (!historicalWeeklyFlows.has(weekKey)) {
        historicalWeeklyFlows.set(weekKey, { inflow: 0, outflow: 0 });
      }
      
      const week = historicalWeeklyFlows.get(weekKey)!;
      const amount = Number(t.amount);
      if (amount >= 0) {
        week.inflow += amount;
      } else {
        week.outflow += Math.abs(amount);
      }
    });

    const weekCount = historicalWeeklyFlows.size || 1;
    let totalInflow = 0;
    let totalOutflow = 0;
    
    historicalWeeklyFlows.forEach(week => {
      totalInflow += week.inflow;
      totalOutflow += week.outflow;
    });

    const avgWeeklyInflow = totalInflow / weekCount;
    const avgWeeklyOutflow = totalOutflow / weekCount;
    const avgWeeklyNet = avgWeeklyInflow - avgWeeklyOutflow;

    const adjustmentsByWeek = new Map<string, number>();
    adjustments.forEach(adj => {
      if (!adj.isActive) return;
      const amount = Number(adj.amount);
      const effectiveDate = new Date(adj.effectiveDate);
      
      if (adj.recurrence === "once") {
        const weekKey = format(startOfWeek(effectiveDate), "yyyy-MM-dd");
        adjustmentsByWeek.set(weekKey, (adjustmentsByWeek.get(weekKey) || 0) + amount);
      } else if (adj.recurrence === "weekly") {
        const count = adj.recurrenceCount || 1;
        for (let i = 0; i < count; i++) {
          const weekDate = addWeeks(effectiveDate, i);
          const weekKey = format(startOfWeek(weekDate), "yyyy-MM-dd");
          adjustmentsByWeek.set(weekKey, (adjustmentsByWeek.get(weekKey) || 0) + amount);
        }
      } else if (adj.recurrence === "monthly") {
        const count = adj.recurrenceCount || 1;
        for (let i = 0; i < count; i++) {
          const monthDate = new Date(effectiveDate);
          monthDate.setMonth(monthDate.getMonth() + i);
          const weekKey = format(startOfWeek(monthDate), "yyyy-MM-dd");
          adjustmentsByWeek.set(weekKey, (adjustmentsByWeek.get(weekKey) || 0) + amount);
        }
      }
    });

    const projection: Array<{
      week: string;
      weekLabel: string;
      balance: number;
      baselineBalance: number;
      inflow: number;
      outflow: number;
      adjustment: number;
    }> = [];

    let runningBalance = openingBalance;
    let baselineBalance = openingBalance;

    for (let i = 0; i < horizonWeeks; i++) {
      const weekDate = addWeeks(startDate, i);
      const weekKey = format(startOfWeek(weekDate), "yyyy-MM-dd");
      const weekLabel = format(weekDate, "MMM dd");
      
      const adjustment = adjustmentsByWeek.get(weekKey) || 0;
      const weeklyNet = avgWeeklyNet + adjustment;
      
      runningBalance += weeklyNet;
      baselineBalance += avgWeeklyNet;

      projection.push({
        week: weekKey,
        weekLabel,
        balance: parseFloat(runningBalance.toFixed(2)),
        baselineBalance: parseFloat(baselineBalance.toFixed(2)),
        inflow: parseFloat(avgWeeklyInflow.toFixed(2)),
        outflow: parseFloat(avgWeeklyOutflow.toFixed(2)),
        adjustment: parseFloat(adjustment.toFixed(2)),
      });
    }

    return projection;
  }, [selectedForecast, transactions, adjustments, categories]);

  const summaryMetrics = useMemo(() => {
    if (!projectionData.length) return { currentBalance: 0, projectedBalance: 0, avgWeeklyNet: 0, lowPoint: 0 };
    
    const currentBalance = Number(selectedForecast?.openingBalance) || 0;
    const projectedBalance = projectionData[projectionData.length - 1]?.balance || 0;
    const avgWeeklyNet = projectionData.length > 0 
      ? (projectedBalance - currentBalance) / projectionData.length 
      : 0;
    const lowPoint = Math.min(...projectionData.map(p => p.balance));

    return { currentBalance, projectedBalance, avgWeeklyNet, lowPoint };
  }, [projectionData, selectedForecast]);

  const handleCreateForecast = () => {
    createForecastMutation.mutate({
      name: newForecastName,
      openingBalance: newOpeningBalance,
      horizonWeeks: parseInt(newHorizonWeeks),
      lookbackWeeks: parseInt(newLookbackWeeks),
      startDate: format(new Date(), "yyyy-MM-dd"),
    });
  };

  const handleCreateAdjustment = () => {
    if (!selectedForecastId) return;
    createAdjustmentMutation.mutate({
      forecastId: selectedForecastId,
      label: adjLabel,
      amount: adjAmount,
      effectiveDate: adjDate,
      recurrence: adjRecurrence,
      recurrenceCount: parseInt(adjRecurrenceCount),
    });
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card px-6 py-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/">
              <Button variant="ghost" size="icon" data-testid="button-back">
                <ArrowLeft className="w-4 h-4" />
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold text-foreground">Cash Forecast</h1>
              <p className="text-sm text-muted-foreground">Predict future cash flow based on historical patterns</p>
            </div>
          </div>
          <Dialog open={showNewForecast} onOpenChange={setShowNewForecast}>
            <DialogTrigger asChild>
              <Button data-testid="button-new-forecast">
                <Plus className="w-4 h-4 mr-2" />
                New Forecast
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create New Forecast</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 pt-4">
                <div>
                  <Label>Forecast Name</Label>
                  <Input 
                    value={newForecastName} 
                    onChange={(e) => setNewForecastName(e.target.value)}
                    placeholder="e.g., Q1 2026 Forecast"
                    data-testid="input-forecast-name"
                  />
                </div>
                <div>
                  <Label>Opening Balance ($)</Label>
                  <Input 
                    type="number"
                    value={newOpeningBalance} 
                    onChange={(e) => setNewOpeningBalance(e.target.value)}
                    placeholder="Current cash balance"
                    data-testid="input-opening-balance"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Forecast Horizon (weeks)</Label>
                    <Input 
                      type="number"
                      value={newHorizonWeeks} 
                      onChange={(e) => setNewHorizonWeeks(e.target.value)}
                      data-testid="input-horizon-weeks"
                    />
                  </div>
                  <div>
                    <Label>Lookback Period (weeks)</Label>
                    <Input 
                      type="number"
                      value={newLookbackWeeks} 
                      onChange={(e) => setNewLookbackWeeks(e.target.value)}
                      data-testid="input-lookback-weeks"
                    />
                  </div>
                </div>
                <Button 
                  className="w-full" 
                  onClick={handleCreateForecast}
                  disabled={!newForecastName || !newOpeningBalance || createForecastMutation.isPending}
                  data-testid="button-create-forecast"
                >
                  {createForecastMutation.isPending ? "Creating..." : "Create Forecast"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </header>

      <main className="p-6">
        {forecasts.length === 0 ? (
          <Card className="p-12 text-center">
            <TrendingUp className="w-12 h-12 mx-auto text-muted-foreground mb-4" />
            <h2 className="text-xl font-semibold mb-2">No Forecasts Yet</h2>
            <p className="text-muted-foreground mb-4">
              Create your first cash forecast to predict future cash flow based on your transaction history.
            </p>
            <Button onClick={() => setShowNewForecast(true)} data-testid="button-create-first-forecast">
              <Plus className="w-4 h-4 mr-2" />
              Create Your First Forecast
            </Button>
          </Card>
        ) : (
          <div className="space-y-6">
            <div className="flex items-center gap-4">
              <Label>Select Forecast:</Label>
              <Select 
                value={selectedForecastId?.toString() || ""} 
                onValueChange={(v) => setSelectedForecastId(parseInt(v))}
              >
                <SelectTrigger className="w-64" data-testid="select-forecast">
                  <SelectValue placeholder="Choose a forecast" />
                </SelectTrigger>
                <SelectContent>
                  {forecasts.map(f => (
                    <SelectItem key={f.id} value={f.id.toString()}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedForecast && (
                <Button 
                  variant="destructive" 
                  size="sm"
                  onClick={() => deleteForecastMutation.mutate(selectedForecast.id)}
                  data-testid="button-delete-forecast"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              )}
            </div>

            {selectedForecast && (
              <>
                <div className="grid gap-4 md:grid-cols-4">
                  <Card className="p-4">
                    <div className="flex items-center gap-2 text-muted-foreground mb-1">
                      <DollarSign className="w-4 h-4" />
                      <span className="text-sm">Opening Balance</span>
                    </div>
                    <p className="text-2xl font-bold text-foreground">
                      ${summaryMetrics.currentBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </p>
                  </Card>
                  <Card className="p-4">
                    <div className="flex items-center gap-2 text-muted-foreground mb-1">
                      <TrendingUp className="w-4 h-4" />
                      <span className="text-sm">Projected Balance</span>
                    </div>
                    <p className={`text-2xl font-bold ${summaryMetrics.projectedBalance >= 0 ? "text-foreground" : "text-destructive"}`}>
                      ${summaryMetrics.projectedBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </p>
                  </Card>
                  <Card className="p-4">
                    <div className="flex items-center gap-2 text-muted-foreground mb-1">
                      <Calendar className="w-4 h-4" />
                      <span className="text-sm">Avg Weekly Net</span>
                    </div>
                    <p className={`text-2xl font-bold ${summaryMetrics.avgWeeklyNet >= 0 ? "text-foreground" : "text-destructive"}`}>
                      ${summaryMetrics.avgWeeklyNet.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </p>
                  </Card>
                  <Card className="p-4">
                    <div className="flex items-center gap-2 text-muted-foreground mb-1">
                      <Settings className="w-4 h-4" />
                      <span className="text-sm">Lowest Point</span>
                    </div>
                    <p className={`text-2xl font-bold ${summaryMetrics.lowPoint >= 0 ? "text-foreground" : "text-destructive"}`}>
                      ${summaryMetrics.lowPoint.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </p>
                  </Card>
                </div>

                <Card className="p-6">
                  <h3 className="text-lg font-semibold mb-4">Projected Cash Balance</h3>
                  <div className="h-80">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={projectionData}>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="weekLabel" className="text-xs" />
                        <YAxis tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`} className="text-xs" />
                        <Tooltip 
                          formatter={(value: number) => [`$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, ""]}
                          contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))" }}
                        />
                        <Legend />
                        <ReferenceLine y={0} stroke="hsl(var(--destructive))" strokeDasharray="3 3" />
                        <Line 
                          type="monotone" 
                          dataKey="balance" 
                          name="With Adjustments"
                          stroke="hsl(var(--primary))" 
                          strokeWidth={2}
                          dot={false}
                        />
                        <Line 
                          type="monotone" 
                          dataKey="baselineBalance" 
                          name="Baseline"
                          stroke="hsl(var(--muted-foreground))" 
                          strokeWidth={1}
                          strokeDasharray="5 5"
                          dot={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                <Card className="p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold">Weekly Breakdown</h3>
                  </div>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={projectionData}>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                        <XAxis dataKey="weekLabel" className="text-xs" />
                        <YAxis tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`} className="text-xs" />
                        <Tooltip 
                          formatter={(value: number) => [`$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, ""]}
                          contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))" }}
                        />
                        <Legend />
                        <Bar dataKey="inflow" name="Avg Inflow" fill="hsl(142 76% 36%)" />
                        <Bar dataKey="outflow" name="Avg Outflow" fill="hsl(var(--destructive))" />
                        <Bar dataKey="adjustment" name="Adjustment" fill="hsl(var(--primary))" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                <Card className="p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold">Manual Adjustments</h3>
                    <Dialog open={showNewAdjustment} onOpenChange={setShowNewAdjustment}>
                      <DialogTrigger asChild>
                        <Button size="sm" data-testid="button-add-adjustment">
                          <Plus className="w-4 h-4 mr-2" />
                          Add Adjustment
                        </Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>Add Manual Adjustment</DialogTitle>
                        </DialogHeader>
                        <div className="space-y-4 pt-4">
                          <div>
                            <Label>Description</Label>
                            <Input 
                              value={adjLabel} 
                              onChange={(e) => setAdjLabel(e.target.value)}
                              placeholder="e.g., Expected tax refund"
                              data-testid="input-adjustment-label"
                            />
                          </div>
                          <div>
                            <Label>Amount (+ for inflow, - for outflow)</Label>
                            <Input 
                              type="number"
                              value={adjAmount} 
                              onChange={(e) => setAdjAmount(e.target.value)}
                              placeholder="e.g., 5000 or -2000"
                              data-testid="input-adjustment-amount"
                            />
                          </div>
                          <div>
                            <Label>Effective Date</Label>
                            <Input 
                              type="date"
                              value={adjDate} 
                              onChange={(e) => setAdjDate(e.target.value)}
                              data-testid="input-adjustment-date"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <Label>Recurrence</Label>
                              <Select value={adjRecurrence} onValueChange={setAdjRecurrence}>
                                <SelectTrigger data-testid="select-recurrence">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="once">One-time</SelectItem>
                                  <SelectItem value="weekly">Weekly</SelectItem>
                                  <SelectItem value="monthly">Monthly</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            {adjRecurrence !== "once" && (
                              <div>
                                <Label>Occurrences</Label>
                                <Input 
                                  type="number"
                                  value={adjRecurrenceCount} 
                                  onChange={(e) => setAdjRecurrenceCount(e.target.value)}
                                  min="1"
                                  data-testid="input-recurrence-count"
                                />
                              </div>
                            )}
                          </div>
                          <Button 
                            className="w-full" 
                            onClick={handleCreateAdjustment}
                            disabled={!adjLabel || !adjAmount || !selectedForecastId || createAdjustmentMutation.isPending}
                            data-testid="button-save-adjustment"
                          >
                            {createAdjustmentMutation.isPending ? "Saving..." : "Add Adjustment"}
                          </Button>
                        </div>
                      </DialogContent>
                    </Dialog>
                  </div>
                  
                  {adjustments.length === 0 ? (
                    <p className="text-muted-foreground text-center py-8">
                      No adjustments yet. Add expected income or expenses to refine your forecast.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {adjustments.map(adj => (
                        <div key={adj.id} className="flex items-center justify-between p-3 bg-secondary/30 rounded-lg">
                          <div>
                            <p className="font-medium">{adj.label}</p>
                            <p className="text-sm text-muted-foreground">
                              {format(new Date(adj.effectiveDate), "MMM dd, yyyy")}
                              {adj.recurrence !== "once" && ` (${adj.recurrence}, ${adj.recurrenceCount}x)`}
                            </p>
                          </div>
                          <div className="flex items-center gap-4">
                            <p className={`font-bold ${Number(adj.amount) >= 0 ? "text-foreground" : "text-destructive"}`}>
                              ${Number(adj.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </p>
                            <Button 
                              variant="ghost" 
                              size="sm"
                              onClick={() => deleteAdjustmentMutation.mutate(adj.id)}
                              data-testid={`button-delete-adjustment-${adj.id}`}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
