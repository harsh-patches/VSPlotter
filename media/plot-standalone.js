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
    
    // Extract X values
    data.push(fileData.rowData.map(row => convertToPoint(row[settings.x])));

    // Extract Y values
    settings.y.forEach(name => {
        data.push(fileData.rowData.map(row => convertToPoint(row[name])));
    });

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
 * Parses the content of a CSV string into headers and row objects.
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
                // Convert currentRow to an object with header keys
                const rowObject = Object.fromEntries(
                    headers.map((key, index) => [key, currentRow[index] ?? ""])
                );
                rows.push(rowObject);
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
        const rowObject = Object.fromEntries(
            headers.map((key, index) => [key, currentRow[index] ?? ""])
        );
        rows.push(rowObject);
    }

    return { headers : headers, 
             rowData : rows };
}

function readAndParseCSV(filename) {
    readFileContent(filename, content => {
        const fileData = parseCSVContent(content);
        createAGGrid(fileData);
        createDefaultPlot(fileData);
    });
}

// Helper function to create a uPlot object
function createPlot(fileData, settings) {
    const opts = settings.opts || defaultPlotOptions(settings.y.join(', '), settings.x, settings.y);
    const data = createPlotData(fileData, settings);

    console.log(opts, settings, data);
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
    initUI(fileData.headers, settings.x, settings.y[0]);

    return chart;
}

// Helper function to create a uPlot object with the first column selected
function createDefaultPlot(fileData) {
    return createPlot(fileData, { x: fileData.headers[0], y: [fileData.headers[0]] });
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

function plotColumns(columns) {
    const xselect = document.getElementById('xselect');
    createPlot(createPlot.currentChart.data, { x: xselect.value, y: [...columns]});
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

        createAGGrid(SAMPLE_DATA);
        createDefaultPlot(SAMPLE_DATA);

        // Prevent browser default behavior globally
        window.addEventListener("dragover", (e) => e.preventDefault());
        window.addEventListener("drop", (e) => e.preventDefault());
    
        const dropArea = document.getElementById('drop-area');
        dropArea.addEventListener('dragover', e => {
            e.preventDefault();
            dropArea.classList.add('dragover');
        });
    
        dropArea.addEventListener('dragleave', () => {
            dropArea.classList.remove('dragover');
        });
    
        dropArea.addEventListener('drop', e => {
            e.preventDefault();
            dropArea.classList.remove('dragover');
        
            const file = e.dataTransfer.files[0];
            if (file && file.type === 'text/csv') {
                readAndParseCSV(file);
            } else {
                alert('Please drop a CSV file.');
            }
        });
    }

}