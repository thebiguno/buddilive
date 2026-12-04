import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { AppProvider } from '../context/AppContext';
import { mockApi } from './mock-api';
import { api } from '../lib/api';
import {
    BudgetVsActualReport,
    MonthlyCashFlowReport,
    SavingsRateReport,
    YearOverYearReport,
} from '../components/reports/BarReport';
import { BalancesOverTimeReport, NetWorthOverTimeReport } from '../components/reports/LineReport';
import { PieReport } from '../components/reports/PieReport';
import {
    TopPayeesBySpendReport,
    ProjectedBalanceReport,
    DebtPaydownReport,
} from '../components/reports/AdvancedReports';

// Recharts is replaced by stubs that record the props each series element was
// given, so the test can assert on isAnimationActive without depending on
// recharts' internal rendering.
const seriesProps = [];

function series(kind) {
    return function Stub(props) {
        seriesProps.push({ kind, props });
        return null;
    };
}

vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }) => children,
    BarChart: ({ children }) => children,
    LineChart: ({ children }) => children,
    PieChart: ({ children }) => children,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    Legend: () => null,
    ReferenceLine: () => null,
    Cell: () => null,
    Bar: series('Bar'),
    Line: series('Line'),
    Pie: series('Pie'),
}));

function renderReport(element) {
    return render(
        <AppProvider userConfig={{ identifier: 'test@example.ca' }}>
            {element}
        </AppProvider>
    );
}

async function renderedSeries(element, apiStub) {
    mockApi();
    apiStub();
    seriesProps.length = 0;
    renderReport(element);
    await waitFor(() => expect(seriesProps.length).toBeGreaterThan(0));
    return seriesProps;
}

describe('report charts render without animation', () => {
    beforeEach(() => {
        seriesProps.length = 0;
    });

    it('disables animation on every bar/line/pie series of every report', async () => {
        const cases = [
            [() => api.reports.budgetVsActual.mockResolvedValue({
                data: [{ category: 'Food', budgeted: 100, actual: 90 }],
            }), <BudgetVsActualReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.monthlyCashFlow.mockResolvedValue({
                data: [{ month: '2026-01', income: 100, expenses: 90, net: 10 }],
            }), <MonthlyCashFlowReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.savingsRate.mockResolvedValue({
                data: [{ month: '2026-01', savingsRate: 12.5 }],
            }), <SavingsRateReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.yearOverYear.mockResolvedValue({
                currentPeriod: '2026',
                previousPeriod: '2025',
                data: [{ category: 'Food', current: 10, previous: 20 }],
            }), <YearOverYearReport options={{ query: 'interval=PLUGIN_FILTER_THIS_YEAR' }} />],
            [() => api.reports.balancesOverTime.mockResolvedValue({
                data: [{ date: '2026-01-01', a7: 100 }],
            }), <BalancesOverTimeReport
                options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }}
                accountTree={[{ nodeType: 'account', id: 7, name: 'Test Checking' }]}
            />],
            [() => api.reports.netWorth.mockResolvedValue({
                data: [{ date: '2026-01-01', netWorth: 100 }],
            }), <NetWorthOverTimeReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.pie.mockResolvedValue({
                data: [{ label: 'Food', amount: 90, formattedAmount: '$90.00' }],
            }), <PieReport type="E" options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.topPayeesBySpend.mockResolvedValue({
                totalSpendFormatted: '$90.00',
                data: [{ payee: 'Grocery store', spend: 90, percentFormatted: '100%', spendFormatted: '$90.00' }],
            }), <TopPayeesBySpendReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
            [() => api.reports.projectedBalance.mockResolvedValue({
                data: [{ date: '2026-01-01', netWorth: 100 }],
            }), <ProjectedBalanceReport options={{ days: 90 }} accountTree={[]} />],
            [() => api.reports.debtPaydown.mockResolvedValue({
                series: [{ id: 7, name: 'Test Credit' }],
                data: [{ date: '2026-01-01', a7: 100 }],
            }), <DebtPaydownReport options={{ query: 'interval=PLUGIN_FILTER_THIS_MONTH' }} />],
        ];

        for (const [stub, element] of cases) {
            const rendered = await renderedSeries(element, stub);
            expect(rendered.length, 'expected the report to render at least one series').toBeGreaterThan(0);
            for (const { kind, props } of rendered) {
                expect(props.isAnimationActive, `${kind} series should not animate`).toBe(false);
            }
        }
    });
});