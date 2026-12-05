describe('lazy statistics chart module', () => {
    it('exports the generic mixed-chart renderer with all dashboard components registered', () => {
        jest.isolateModules(() => {
            const { Chart: ChartJS, BarController, LineController } =
                jest.requireActual<typeof import('chart.js')>('chart.js');
            const { Chart } = jest.requireActual<typeof import('react-chartjs-2')>('react-chartjs-2');
            // The CommonJS wrapper registers its typed charts on import; the production bundle tree-shakes them.
            ChartJS.unregister(BarController, LineController);
            const { default: StatisticsChart } = jest.requireActual<typeof import('../src/components/statistics-chart')>(
                '../src/components/statistics-chart',
            );
            expect(StatisticsChart).toBe(Chart);
            for (const id of ['bar', 'line']) expect(ChartJS.registry.getController(id)).toBeDefined();
            for (const id of ['bar', 'line', 'point']) expect(ChartJS.registry.getElement(id)).toBeDefined();
            for (const id of ['category', 'linear']) expect(ChartJS.registry.getScale(id)).toBeDefined();
            for (const id of ['title', 'tooltip', 'legend', 'filler']) expect(ChartJS.registry.getPlugin(id)).toBeDefined();
        });
    });
});
