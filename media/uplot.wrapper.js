// uplot-example.js

// ============================================
//          PUBLIC FUNCTIONS / CONSTANTS
// ============================================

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

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

function showElement(elementId) {
    const element = document.getElementById(elementId);
    if (element && (element.style.display === 'none' || element.classList.contains('hidden'))) {
        element.style.display = 'block';
        element.classList.remove('hidden');
    }
}

function hideElement(elementId) {
    const element = document.getElementById(elementId);
    if (element && !element.classList.contains('hidden')) {
            element.style.display = 'none';
            element.classList.add('hidden');
    }
}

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

function readFileContent(filename, callback) {
    if (filename) {
        const reader = new FileReader();
        reader.onload = function(e) {
            callback(e.target.result);
        };
        reader.onerror = function(err) {
            console.error('Error reading file:', err);
        };
        reader.readAsText(filename);
    }
}

/**
 * Parse CSV Content into local file data
 * @param {string} csvContent - The content of the CSV file as a string
 * @returns {Object} - An object where each key is a column header and the value is an array of column values
 */
function parseCSV(csvContent) {
    const result = {};
    const { headers, rows } = parseCSVContent(csvContent);

    headers.forEach(header => {
        result[header.trim()] = [];
    });

    rows.forEach(row => {
        if (row.length === headers.length) {
            headers.forEach((header, index) => {
                result[header.trim()].push(row[index].trim());
            });
        }
    });
    return result;
}

/**
 * Parses the content of a CSV string into headers and rows.
 * @param content - The CSV content as a string
 * @returns An object containing headers and rows parsed from the CSV content
 */
function parseCSVContent(content) {
    const headers = [];
    const rows = [];
    let currentRow = [];
    let currentValue = '';
    let insideQuotes = false;

    for (let i = 0; i < content.length; i++) {
        const char = content[i];

        if (char === '"') {
            if (insideQuotes && content[i + 1] === '"') {
                // Handle escaped quotes
                currentValue += '"';
                i++;
            } else {
                insideQuotes = !insideQuotes;
            }
        } else if (char === ',' && !insideQuotes) {
            currentRow.push(currentValue);
            currentValue = '';
        } else if (char === '\n' && !insideQuotes) {
            currentRow.push(currentValue);
            if (headers.length === 0) {
                headers.push(...currentRow);
            } else {
                rows.push(currentRow);
            }
            currentRow = [];
            currentValue = '';
        } else {
            currentValue += char;
        }
    }

    // Handle the last row if it doesn't end with a newline
    if (currentValue !== '' || currentRow.length > 0) {
        currentRow.push(currentValue);
        rows.push(currentRow);
    }

    return { headers, rows };
}

function readAndParseCSV(filename) {
    readFileContent(filename, content => {
        const data = parseCSV(content);
            createDefaultPlot(data);
    });
}

// Helper function to create a uPlot object
function createPlot(fileData, settings) {
    const opts = settings.opts || defaultPlotOptions(settings.y.join(', '), settings.x, settings.y);
    const data = createPlotData(fileData, settings);
    const chart = new uPlot(opts, data, document.getElementById(opts.id));

    // Log if data is valid
    validateData(data);

    // Delete the previous chart if it exists and store the new chart in a static variable
    if (typeof createPlot.currentChart !== 'undefined') {
        createPlot.currentChart.chart.destroy();
    }
    createPlot.currentChart = {
        chart: chart,
        data: fileData
    };

    // Update global data and UI
    initUI(Object.keys(fileData), settings.x, settings.y[0]);

    return chart;
}

// Helper function to create a uPlot object with the first column selected
function createDefaultPlot(fileData) {
    const keys = Object.keys(fileData);
    return createPlot(fileData, { x: keys[0], y: [keys[0]] });
}

// ============================================
//              PRIVATE FUNCTIONS
// ============================================

// Function to populate the dropdown
function populateDropdown(dropdown, options) {
    dropdown.innerHTML = '';
    options.forEach(optionText => {
        // Create a new <option> element
        const optionElement = document.createElement('option');
        optionElement.value = optionText; // Set the value attribute
        optionElement.textContent = optionText; // Set the display text

        // Append the <option> element to the <select> element
        dropdown.appendChild(optionElement);
    });
}

// Initialize display
function initUI(column_names, x, y) {
    const xselect = document.getElementById('xselect');
    const yselect = document.getElementById('yselect');

    if (xselect) {
        populateDropdown(xselect, column_names);
        xselect.selectedIndex = column_names.indexOf(x);
    }
    if (yselect) {
        populateDropdown(yselect, column_names);
        yselect.selectedIndex = column_names.indexOf(y);
    }


    // Show the plot options
    showElement('chartOptions');
}

function validateData(data) {
    if (!Array.isArray(data) || data.length === 0) {
      console.error("Data must be a non-empty array.");
      return false;
    }
  
    const xValues = data[0];
    if (!Array.isArray(xValues)) {
      console.error("First element of data must be an array of X values.");
      return false;
    }
  
    for (let i = 1; i < data.length; i++) {
      if (!Array.isArray(data[i])) {
        console.error(`Y series ${i} is not an array.`);
        return false;
      }
      if (data[i].length !== xValues.length) {
        console.error(`Y series ${i} length (${data[i].length}) does not match X length (${xValues.length}).`);
        return false;
      }
    }
    
    console.log("Data is valid.");
    return true;
}
  

// Define the function you want to call on form submission
function updateChart(event) {
    // Prevent the form from submitting normally
    event.preventDefault();

    console.log("Updating Chart Options...");

    // Get the form data
    const formData = new FormData(event.target);
    const data = {};
    formData.forEach((value, key) => {
        data[key] = value;
    });

    createPlot(createPlot.currentChart.data, { x: data['xselect'], y: [data['yselect']]});
}

// Function to handle incoming messages from VSCode extension
function handleVSCodeMessage(message) {

    if (isVsCodeEnvironment()) {
        switch (message.command) {
            case 'updateData':
                document.getElementById('data').innerText = message.data;
                break;
            case 'createPlot':
                console.log('Received response:', message.data);
                createPlot(message.data.data, message.data.settings);
                break;
        }
    } else {
        console.error("Unable to handle VSCode messages in local environment");
    }
}

// ============================================
//                    MAIN
// ============================================

// Initialize the current page
function setupDocument() {

    if (isVsCodeEnvironment()) {
        console.log("Running in VSCode extension");
        const vscode = acquireVsCodeApi();

        // Listen for messages from the extension
        window.addEventListener('message', event => {
            const message = event.data; // The JSON data
            handleVSCodeMessage(message);
        });

        vscode.postMessage({ command: 'initComplete' });
    } else {
        console.log("Running in a local environment");

        document.getElementById('chartOptions').addEventListener('submit', updateChart);

        // Show the file browser
        showElement('browse');

        // Read the file from a file input
        document.getElementById('fileInput').addEventListener('change', function(event) {
            readAndParseCSV(event.target.files[0]);
        });
    }
}