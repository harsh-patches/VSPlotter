// uplot-example.js

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

if (isVsCodeEnvironment()) {
    console.log("Running in VSCode extension");
    const vscode = acquireVsCodeApi();
} else {
    console.log("Running in a local environment");
}

// Default colors for series
const DEFAULT_COLORS = [
    ['Blue', 'rgba(0, 0, 255, 0.2)'],
    ['Red', 'rgba(255, 0, 0, 0.2)'],
    ['Green', 'rgba(0, 128, 0, 0.2)'],
    ['Purple', 'rgba(128, 0, 128, 0.2)'],
    ['Orange', 'rgba(255, 165, 0, 0.2)'],
    ['Maroon', 'rgba(128, 0, 0, 0.2)'],
    ['Aqua', 'rgba(0, 255, 255, 0.2)'],
    ['Lime', 'rgba(0, 255, 0, 0.2)'],
    ['White', 'rgba(255, 255, 255, 0.2)'],
    ['Olive', 'rgba(128, 128, 0, 0.2)'],
    ['Fuchsia', 'rgba(255, 0, 255, 0.2)'],
    ['Navy', 'rgba(0, 0, 128, 0.2)'],
    ['Silver', 'rgba(192, 192, 192, 0.2)'],
    ['Teal', 'rgba(0, 128, 128, 0.2)'],
    ['Yellow', 'rgba(255, 255, 0, 0.2)'],
    ['Cyan', 'rgba(0, 255, 255, 0.2)'],
    ['Magenta', 'rgba(255, 0, 255, 0.2)'],
    ['Indigo', 'rgba(75, 0, 130, 0.2)'],
    ['Turquoise', 'rgba(64, 224, 208, 0.2)'],
    ['Violet', 'rgba(238, 130, 238, 0.2)']
];

// Create a default options object from the given settings
function defaultPlotOptions(title, x, y) {
    return {
        title: title,
        id: 'chart',
        width: 800,
        height: 400,
        scales: {
            x: { time: false },
            y: { auto: true }
        },
        series: [{ label: x }].concat(y.map((name, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: name,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1]
            };
        })),
        axes: new Array(y.length + 1).fill({
            stroke: '#fff',
            grid: { stroke: '#333' },
            ticks: { stroke: '#fff', font: '12px Arial' }
        }),
        legend: {
            show: true,
            position: 'top',
            labels: {
                color: '#fff'
            }
        }
    };
}

// Convert a single value to a point for plotting
function convertToPoint(strOrNumber) {
    let value = Number(strOrNumber);
    return isNaN(value) ? null : value;
}

// Convert local file data into series data
function createPlotData(fileData, settings) {
    let data = [];
    const keys = Object.keys(fileData);
    
    if (keys.includes(settings.x)) {
        data.push(fileData[settings.x].map(str => convertToPoint(str)));
        settings.y.forEach(name => {
            if (keys.includes(name)) {
                data.push(fileData[name].map(str => convertToPoint(str)));
            } else {
                console.error(`Invalid Plot Settings, "${name}" not found in data`);
            }
        });
    } else {
        console.error(`Invalid Plot Settings, "${settings.x}" not found in data`);
    }
    return data;
}

/**
 * Parse CSV Content into local file data
 * @param {string} csvContent - The content of the CSV file as a string
 * @returns {Object} - An object where each key is a column header and the value is an array of column values
 */
function parseCSV(csvContent) {
    const result = {};
    const lines = csvContent.split('\n');
  
    // Return early if no data is available
    if (lines.length < 2) {
      return result;
    }
  
    // Extract headers from the first line
    const headers = lines[0].split(',').map(header => header.trim());
    headers.forEach(header => {
      result[header] = [];
    });
  
    // Iterate through each line after the header
    for (let i = 1; i < lines.length; i++) {
      const columns = lines[i].split(',').map(value => value.trim());
  
      // Add each value to the corresponding column array
      if (columns.length === headers.length) {
        headers.forEach((header, index) => {
          result[header].push(columns[index]);
        });
      } else {
        console.error(`Skipping invalid row ${i}`);
      }
    }
  
    return result;
}

// Helper function to create a uPlot object
function createPlot(dataIn, settings) {
    // Determine whether to parse CSV from a given filename or use the provided data
    const fileData = (typeof dataIn === 'string') ? parseCSV(dataIn) : dataIn;

    // Set default options if not provided
    const opts = settings.opts || defaultPlotOptions(settings.y.join(', '), settings.x, settings.y);
    
    // Create plot data
    const data = createPlotData(fileData, settings);
    
    // Return the chart
    let chart = new uPlot(opts, data, document.getElementById(opts.id));
    return chart;
}

// Code to read a file when selected by the user
let fileContent = "";
let fileData = "";
document.getElementById('fileInput').addEventListener('change', function(event) {
    const file = event.target.files[0];
    if (file) {
        const reader = new FileReader();
        
        reader.onload = function(e) {
            fileContent = e.target.result;
            fileData = parseCSV(fileContent);
            keys = Object.keys(fileData)
            createPlot(fileData, {
                x : keys[0],
                y : [keys[0]]
            });

            // Show hidden elements
            document.getElementById("plotOptions").classList.toggle('hidden');
        };
        
        reader.onerror = function(err) {
            console.error('Error reading file:', err);
        };
        
        reader.readAsText(file);
    }
});