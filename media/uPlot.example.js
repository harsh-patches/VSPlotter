// uplot-wrapper.js

// Generate 100,000 data points
const dataLength = 100000;
const x = Array.from({ length: dataLength }, (_, i) => i);
const y = Array.from({ length: dataLength }, () => Math.random() * 100);

// Create the uPlot chart
const data = [x, y];

const opts = {
    title: "Plotting 100,000 Data Points",
    id: 'chart',
    width: 800,
    height: 400,
    scales: {
        x: { time: false },
        y: { auto: true },
    },
    series: [
        {label:'X'},
        {
            label: 'Y',
            stroke: 'blue', /* Line color */
            fill: 'rgba(0, 255, 255, 0.2)' /* Area fill color */
        }
    ],
    axes: [
        {
            stroke: '#fff', /* Axis line color */
            grid: { stroke: '#333' }, /* Grid color */
            ticks: { stroke: '#fff', font: '12px Arial' }, /* Tick marks and labels color */
        },
        {
            stroke: '#fff',
            grid: { stroke: '#333' },
            ticks: { stroke: '#fff', font: '12px Arial' },
        }
    ],
    legend: {
        show: true,
        position: 'top',
        labels: {
            color: '#fff'
        }
    },
};

window.addEventListener('load', () => {
    new uPlot(opts, data, document.getElementById('chart'));
});