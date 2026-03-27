// uplot-example.js

// =========================================
// Globals
// =========================================

let gridInstance = null;
let gridOptions = null;
let gridData = null;
let selectedColumns = new Set();
let enableColumnQuickFilter = false;
let enableAutofitOnLoad = true;
let rowFilterText = '';
let columnFilterText = '';
let visibleColumns = null;
let includeHiddenColumns = false;
let columnFilters = null;
let contextMenuColumn = null; // Track which column was right-clicked
let availableCellClasses = {}; // Cache of available cell classes with their styles
let _pendingGridInit = null; // Accumulator for chunked grid data loading

// Debounce timers for filter inputs
let _rowFilterTimer = null;
let _columnFilterTimer = null;
let _rulesPreviewTimer = null;
const FILTER_DEBOUNCE_MS = 200;
const RULES_PREVIEW_DEBOUNCE_MS = 300;

// =========================================
// Statistics Panel
// =========================================

function toggleStatsPanel() {
    const content = document.getElementById('stats-content');
    const icon = document.getElementById('stats-toggle-icon');
    if (content.style.display === 'none') {
        content.style.display = 'block';
        icon.textContent = '▼';
    } else {
        content.style.display = 'none';
        icon.textContent = '▶';
    }
}

function renderStatistics(statistics) {
    const panel = document.getElementById('stats-panel');
    const tbody = document.getElementById('stats-body');
    if (!panel || !tbody) { return; }

    const isEmpty =
        !statistics ||
        (Array.isArray(statistics) && statistics.length === 0) ||
        (typeof statistics === 'object' && !Array.isArray(statistics) && Object.keys(statistics).length === 0);
    if (isEmpty) {
        tbody.innerHTML = '';
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    tbody.innerHTML = '';

    const fmt = (v) => {
        if (v === undefined || v === null) { return '-'; }
        if (typeof v === 'number') {
            if (Number.isInteger(v)) {
                return v.toLocaleString();
            }
            return v.toFixed(4);
        }
        return String(v);
    };

    /** @type {{ label: string, field?: string, stats: object }[]} */
    let rows;
    if (Array.isArray(statistics)) {
        rows = statistics.map((r) => ({ label: r.label, field: r.field, stats: r.stats }));
    } else {
        rows = Object.entries(statistics).map(([field, stat]) => ({ label: field, field, stats: stat }));
    }

    const appendTd = (tr, text, alignRight, color) => {
        const td = document.createElement('td');
        td.style.padding = '2px 6px';
        if (alignRight) { td.style.textAlign = 'right'; }
        td.style.color = color || '#aaa';
        td.textContent = text;
        tr.appendChild(td);
    };

    for (const { label, field, stats: stat } of rows) {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid rgba(255,255,255,0.05)';
        const td0 = document.createElement('td');
        td0.style.padding = '2px 6px';
        td0.style.color = '#ccc';
        td0.textContent = label;
        if (field && field !== label) {
            td0.title = field;
        }
        row.appendChild(td0);
        appendTd(row, fmt(stat.count), true, '#aaa');
        appendTd(row, fmt(stat.nullCount), true, stat.nullCount > 0 ? '#f48771' : '#aaa');
        appendTd(row, fmt(stat.min), true, '#aaa');
        appendTd(row, fmt(stat.max), true, '#aaa');
        appendTd(row, fmt(stat.mean), true, '#aaa');
        appendTd(row, fmt(stat.median), true, '#aaa');
        appendTd(row, fmt(stat.stdDev), true, '#aaa');
        tbody.appendChild(row);
    }
}

// =========================================
// Constants
// =========================================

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

// Default styles for AG Grid cell classes
const DEFAULT_GRID_STYLES = {
    // Semantic class names
    'cell-pass': { 'backgroundColor': 'green', 'fontWeight': 'bold', 'color': 'white' },
    'cell-fail': { 'backgroundColor': 'darkred', 'fontWeight': 'bold', 'color': 'white' },
    'cell-ok': { 'backgroundColor': 'lightgreen', 'fontWeight': 'bold', 'color': 'black' },
    'cell-warning': { 'backgroundColor': 'yellow', 'fontWeight': 'bold', 'color': 'black', 'fontStyle': 'italic' },
    'cell-error': { 'backgroundColor': 'coral', 'fontWeight': 'bold', 'color': 'black' },
    'cell-info': { 'backgroundColor': 'blue', 'fontWeight': 'bold', 'color': 'white' },
    'cell-special': { 'backgroundColor': 'purple', 'fontWeight': 'bold', 'color': 'white' },
    
    // Color-based aliases and additional colors
    'cell-green': { 'backgroundColor': '#0e7d20', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgreen': { 'backgroundColor': '#4ec9b0', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-red': { 'backgroundColor': '#f14c4c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-darkred': { 'backgroundColor': '#8B0000', 'fontWeight': 'bold', 'color': 'white' },
    'cell-blue': { 'backgroundColor': '#0e639c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightblue': { 'backgroundColor': '#4FC1FF', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-yellow': { 'backgroundColor': '#dcdcaa', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-orange': { 'backgroundColor': '#ce9178', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-purple': { 'backgroundColor': '#c586c0', 'fontWeight': 'bold', 'color': 'white' },
    'cell-pink': { 'backgroundColor': '#d16d9e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-cyan': { 'backgroundColor': '#11a8cd', 'fontWeight': 'bold', 'color': 'white' },
    'cell-gray': { 'backgroundColor': '#6e6e6e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgray': { 'backgroundColor': '#9d9d9d', 'color': '#1e1e1e', 'fontWeight': 'bold' }
};

/**
 * Default AG Grid options.
 * 
 * Column types are automatically inferred from the first data row.
 * By default, numeric columns are converted to numbers during parsing for grids.
 * 
 * To override column types, use columnDefs in your settings:
 * 
 * Example:
 * {
 *   columnDefs: [
 *     { field: 'id', cellDataType: 'number' },      // Force numeric
 *     { field: 'code', cellDataType: 'text' }       // Force text
 *   ]
 * }
 */
const DEFAULT_USER_GRID_OPTIONS = {
    defaultColDef: {
        width: 125,
        sortable: false,
        resizable: true,
        filter: true,
        editable: false,
    },
    domLayout: 'normal',
    enableCellTextSelection: false,
    rowBuffer: 20,
    pagination: false,
    paginationPageSize: 100000,
    suppressAnimationFrame: true,
    suppressColumnMoveAnimation: true,
    suppressCellFocus: true,
    suppressColumnVirtualisation: false,
    suppressRowTransform: true,
    suppressRowVirtualisation: false
};

/**
 * Default Grid User Options (matches VS Code extension defaults)
 */
const DEFAULT_GRID_USER_OPTIONS = {
    enableColumnQuickFilter: false,
    enableAutofitOnLoad: false,
    rowFilterText: '',
    columnFilterText: '',
    columnFilterRegex: true,
    columnFilterCaseSensitive: false,
    columnFilterWholeWord: false,
    visibleColumns: undefined,
    includeHiddenColumns: false,
    columnFilters: undefined,
    styles: DEFAULT_GRID_STYLES
};

const ROW_NUM_NAME = '<Row>';

// =========================================
// Functions
// =========================================

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

// Helper to get value from a column (handles both data and computed columns)
function getColumnValue(columnId, node) {
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === columnId);
    if (colDef && colDef.valueGetter) {
        // Call valueGetter for computed columns
        return colDef.valueGetter({ 
            data: node.data, 
            node: node, 
            colDef: colDef, 
            api: gridInstance, 
            columnApi: gridInstance 
        });
    }
    // For regular data columns, use the field name
    const field = colDef ? colDef.field : columnId;
    return node.data[field];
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

// Toggle Column Visibility
function toggleColumnVisibility(event) {
    const columnId = event.target.dataset.column;
    const isVisible = event.target.checked;

    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    const columnStates = gridInstance.getColumnDefs().map(col => {
        const colIdentifier = col.colId || col.field;
        return {
            ...col,
            hide: (colIdentifier === columnId) ? !isVisible : col.hide
        };
    });

    gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
}

// Create Checkboxes for Sidebar
function createSidebarControls(columnDefs) {
    const container = document.getElementById("column-controls");
    container.innerHTML = "";

    // Create master toggle
    const masterDiv = document.createElement("div");
    masterDiv.className = "column-toggle";

    const masterCheckbox = document.createElement("input");
    masterCheckbox.type = "checkbox";
    masterCheckbox.id = "toggle-all-columns";
    masterCheckbox.checked = true;
    masterCheckbox.onchange = (event) => {
        const allChecked = event.target.checked;
        const visibleColumns = [];
        
        // Only toggle checkboxes for visible (not filtered) columns
        document.querySelectorAll("#column-controls .column-toggle").forEach(div => {
            if (div !== masterDiv && div.style.display !== "none") {
                const cb = div.querySelector("input[type='checkbox']");
                if (cb) {
                    cb.checked = allChecked;
                    visibleColumns.push(cb.dataset.column);
                }
            }
        });
        
        // Apply new column visibility state only to visible columns
        if (gridInstance) {
            const columnStates = gridInstance.getColumnDefs().map(col => {
                // Only update hide state for columns that are currently visible in the filter
                if (visibleColumns.includes(col.field)) {
                    return {
                        ...col,
                        hide: !allChecked
                    };
                }
                // Keep existing hide state for filtered columns
                return col;
            });
            gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
        }

        // Apply column filter if applicable
        if (allChecked) {
            const columnFilter = document.getElementById("column-search").value;
            if (typeof columnFilter === 'string' && columnFilter.length > 0) {
                filterGridColumns(columnFilter);
            }
        }
    };

    const masterLabel = document.createElement("label");
    masterLabel.htmlFor = "toggle-all-columns";
    masterLabel.textContent = "Show / Hide All";

    masterDiv.appendChild(masterCheckbox);
    masterDiv.appendChild(masterLabel);
    container.appendChild(masterDiv);

    // Individual column checkboxes
    columnDefs.forEach(col => {
        const div = document.createElement("div");
        div.className = "column-toggle";
        // Use colId if present, otherwise use field
        const colIdentifier = col.colId || col.field;
        div.dataset.column = colIdentifier;

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = `col-${colIdentifier}`;
        // Check if visibleColumns is set; if so, use it to determine checkbox state
        if (visibleColumns !== null && Array.isArray(visibleColumns)) {
            checkbox.checked = visibleColumns.includes(colIdentifier);
        } else {
            checkbox.checked = true;
        }
        checkbox.dataset.column = colIdentifier;
        checkbox.onchange = toggleColumnVisibility;

        const label = document.createElement("label");
        label.classList.add("column-label");
        // Use headerName if defined, otherwise fall back to field name
        const labelText = col.headerName || col.field;
        label.textContent = labelText;
        label.title = labelText;
        label.onclick = () => {
            // Toggle column selection
            toggleColumnSelection(colIdentifier);
        };

        div.appendChild(checkbox);
        div.appendChild(label);
        container.appendChild(div);
    });

    // Add X-Axis options to dropdown
    const xAxisSelect = document.getElementById("x-axis-select");
    xAxisSelect.innerHTML = "";  // Clear existing options

    columnDefs.forEach(col => {
        const option = document.createElement("option");
        option.value = col.field;
        // Use headerName if defined, otherwise fall back to field name
        option.textContent = col.headerName || col.field;
        xAxisSelect.appendChild(option);
    });

    // Set the default value to the first column
    xAxisColumn = columnDefs[0].field;
    xAxisSelect.value = xAxisColumn;
}

function toKebabCase(str) {
  return str.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

function applyUserOptions(userOptions) {
    if (!userOptions) {
        return;
    }

    if (userOptions.enableAutofitOnLoad !== undefined) {
        enableAutofitOnLoad = userOptions.enableAutofitOnLoad;
        // Update button state
        const autofitToggle = document.getElementById('autofit-onload-toggle');
        if (autofitToggle) {
            if (enableAutofitOnLoad) {
                autofitToggle.classList.add('active');
            } else {
                autofitToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.enableColumnQuickFilter !== undefined) {
        enableColumnQuickFilter = userOptions.enableColumnQuickFilter;
        // Update button state
        const quickFilterToggle = document.getElementById('quick-filter-toggle');
        if (quickFilterToggle) {
            if (enableColumnQuickFilter) {
                quickFilterToggle.classList.add('active');
            } else {
                quickFilterToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.rowFilterText !== undefined) {
        rowFilterText = userOptions.rowFilterText;
    }
    if (userOptions.columnFilterText !== undefined) {
        columnFilterText = userOptions.columnFilterText;
    }
    if (userOptions.columnFilterRegex !== undefined) {
        const regexToggle = document.getElementById('column-regex-toggle');
        if (regexToggle) {
            if (userOptions.columnFilterRegex) {
                regexToggle.classList.add('active');
            } else {
                regexToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.columnFilterCaseSensitive !== undefined) {
        const caseToggle = document.getElementById('column-case-toggle');
        if (caseToggle) {
            if (userOptions.columnFilterCaseSensitive) {
                caseToggle.classList.add('active');
            } else {
                caseToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.columnFilterWholeWord !== undefined) {
        const wholeWordToggle = document.getElementById('column-wholeword-toggle');
        if (wholeWordToggle) {
            if (userOptions.columnFilterWholeWord) {
                wholeWordToggle.classList.add('active');
            } else {
                wholeWordToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.visibleColumns !== undefined) {
        visibleColumns = userOptions.visibleColumns;
    }
    if (userOptions.includeHiddenColumns !== undefined) {
        includeHiddenColumns = userOptions.includeHiddenColumns;
    }
    if (userOptions.columnFilters !== undefined) {
        columnFilters = userOptions.columnFilters;
    }
    if (userOptions.styles) {
        // Cache available cell classes with their styles
        availableCellClasses = {};
        Object.entries(userOptions.styles).forEach(([className, styleObj]) => {
            const styleKey = JSON.stringify(styleObj);
            if (!availableCellClasses[styleKey]) {
                availableCellClasses[styleKey] = {
                    names: [className],
                    style: styleObj
                };
            } else {
                availableCellClasses[styleKey].names.push(className);
            }
        });
        
        // Inject styles provided by user into CSS
        const cssText = Object.entries(userOptions.styles)
        .map(([className, styleObj]) => {
            const rules = Object.entries(styleObj)
            .map(([k, v]) => `${toKebabCase(k)}: ${v};`)
            .join(' ');
            return `.${className} { ${rules} }`;
        })
        .join('\n');
        const styleTag = document.createElement('style');
        styleTag.textContent = cssText;
        document.head.appendChild(styleTag);
    }
}

// Utility to safely evaluate simple expressions like "value === 'PASS' && X > 0"
function buildCellClassRules(rulesObj) {
  if (typeof(rulesObj) === "function")  {
    return rulesObj;
  }

  const result = {};
  for (const [className, expr] of Object.entries(rulesObj)) {
    // Pre-compile the function once per rule for performance
    let compiledFn;
    try {
      compiledFn = Function('params', 'value', `return ${expr}`);
    } catch {
      compiledFn = null;
    }
    result[className] = params => {
      if (!compiledFn) return false;
      try {
        return compiledFn(params, params.value);
      } catch {
        return false;
      }
    };
  }
  return result;
}

/**
 * Creates an AG Grid from parsed CSV data.
 * @param {Object} parsedData - The parsed CSV content with headers and rows.
 * @param {string} containerId - The ID of the HTML element to render the grid.
 */
function createGrid(parsedData, userOptions = DEFAULT_USER_GRID_OPTIONS, containerId = 'grid-container') {
    const gridContainer = document.getElementById(containerId);
    if (!gridContainer) {
        console.error(`Container with ID '${containerId}' not found.`);
        return;
    }

    // Destroy existing grid if it exists
    if (gridInstance) {
        gridInstance.destroy();
        gridInstance = null;
    }

    // Save reference to grid data
    gridData = parsedData;

    // Define column definitions based on headers
    const columnDefs = parsedData.headers.map(header => {
        const colDef = {
            headerName: header,
            field: header
        };
        
        // If the header contains a dot, add a custom valueGetter
        // to ensure AG Grid uses bracket notation instead of treating it as a nested path
        if (header.includes('.')) {
            colDef.valueGetter = (params) => {
                return params.data ? params.data[header] : undefined;
            };
        }
        
        // Set cellDataType based on inferred type for efficient rendering
        if (parsedData.columnTypes && parsedData.columnTypes[header]) {
            const inferredType = parsedData.columnTypes[header];
            if (inferredType === 'number') {
                colDef.cellDataType = 'number';
                // Auto-convert string values to numbers
                colDef.valueParser = (params) => {
                    const value = params.newValue;
                    return value === '' || value === null ? null : Number(value);
                };
            } else {
                colDef.cellDataType = 'text';
            }
        }
        
        return colDef;
    });

    // Override default column definitions with user input
    if (!userOptions.columnDefs) {
        userOptions.columnDefs = columnDefs;
    } else {
        // Merge existing columns with defaults, field by field
        const mergedColumns = columnDefs.map(defaultCol => {
            const userCol = userOptions.columnDefs.find(c => c.field === defaultCol.field);
            if (userCol) {
                const merged = deepMerge({ ...defaultCol }, userCol);
                // Preserve string versions of cellClassRules for serialization
                if (userCol.cellClassRules && typeof Object.values(userCol.cellClassRules)[0] === 'string') {
                    merged._cellClassRulesStrings = userCol.cellClassRules;
                }
                // Preserve valueGetter string and convert to function
                if (userCol.valueGetter && typeof userCol.valueGetter === 'string') {
                    merged._valueGetterString = userCol.valueGetter;
                    try {
                        merged.valueGetter = new Function('params', `return ${userCol.valueGetter}`);
                    } catch (e) {
                        console.error('Invalid valueGetter for', userCol.field, ':', e);
                    }
                }
                return merged;
            }
            return defaultCol;
        });

        // Add any new columns from user settings not in defaults
        for (const userCol of userOptions.columnDefs) {
            if (!mergedColumns.some(c => c.field === userCol.field)) {
                const newCol = { ...userCol };
                // Preserve string versions
                if (userCol.cellClassRules && typeof Object.values(userCol.cellClassRules)[0] === 'string') {
                    newCol._cellClassRulesStrings = userCol.cellClassRules;
                }
                // Preserve valueGetter string and convert to function
                if (userCol.valueGetter && typeof userCol.valueGetter === 'string') {
                    newCol._valueGetterString = userCol.valueGetter;
                    try {
                        newCol.valueGetter = new Function('params', `return ${userCol.valueGetter}`);
                    } catch (e) {
                        console.error('Invalid valueGetter for', userCol.field, ':', e);
                    }
                }
                mergedColumns.push(newCol);
            }
        }

        userOptions.columnDefs = mergedColumns;
    }

    // Define column definitions based on headers
    if (!userOptions.columnDefs) {                
        userOptions.columnDefs = parsedData.headers.map(header => ({
            headerName: header,
            field: header
        }));
    }

    // Create sidebar based on final merged column definitions
    createSidebarControls(userOptions.columnDefs);

    // Grid options
    gridOptions = {
        rowData: parsedData.rowData,
        ...userOptions,
        onGridReady: (params) => {
            // Apply visible columns setting if specified
            if (visibleColumns !== null && Array.isArray(visibleColumns) && visibleColumns.length > 0) {
                const columnStates = userOptions.columnDefs.map(col => ({
                    colId: col.field,
                    hide: !visibleColumns.includes(col.field)
                }));
                params.api.applyColumnState({ state: columnStates, applyOrder: false });
            }
            
            // Apply AG Grid column filters if specified
            if (columnFilters && typeof columnFilters === 'object' && Object.keys(columnFilters).length > 0) {
                try {
                    params.api.setFilterModel(columnFilters);
                    console.log('Applied column filters:', columnFilters);
                } catch (error) {
                    console.error('Failed to apply column filters:', error);
                }
            }
            
            if (enableAutofitOnLoad) {
                autofitVisibleColumns(params.api);
            }
            
            // Apply filter text settings if specified
            if (rowFilterText && rowFilterText.length > 0) {
                const rowSearchInput = document.getElementById('row-search');
                if (rowSearchInput) {
                    rowSearchInput.value = rowFilterText;
                    filterGridRows(rowFilterText);
                }
            }
            
            if (columnFilterText && columnFilterText.length > 0) {
                const columnSearchInput = document.getElementById('column-search');
                if (columnSearchInput) {
                    columnSearchInput.value = columnFilterText;
                    filterColumnList(columnFilterText);
                }
            }
        },
        onColumnHeaderClicked: toggleColumnSelection
    };

    // Pagination and paginationPageSize come only from VS Code settings, merged grid JSON,
    // and defaults — do not override based on row count (disabled pagination must stay off).

    // Initialize AG Grid
    gridInstance = agGrid.createGrid(gridContainer, gridOptions);

    return gridInstance;
}

function debouncedFilterGridRows(filterText) {
    clearTimeout(_rowFilterTimer);
    _rowFilterTimer = setTimeout(() => filterGridRows(filterText), FILTER_DEBOUNCE_MS);
}

function debouncedFilterColumnList(filterText) {
    clearTimeout(_columnFilterTimer);
    _columnFilterTimer = setTimeout(() => filterColumnList(filterText), FILTER_DEBOUNCE_MS);
}

// Function to apply the quick filter on the grid
function filterGridRows(filterText) {
    if (gridInstance) {
        gridInstance.setGridOption("quickFilterText", filterText);
    }
    else {
        console.error("Grid instance is null");
    }
}

function filterGridColumns(filterText) {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    // Get the status of the checkboxes
    const checkboxes = document.querySelectorAll("#column-controls input[type='checkbox']");
    const columnChecked = {};
    checkboxes.forEach(checkbox => {
        columnChecked[checkbox.dataset.column] = checkbox.checked;
    });

    // Check if regex is enabled
    const regexToggle = document.getElementById('column-regex-toggle');
    const caseToggle = document.getElementById('column-case-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const useRegexMode = regexToggle ? regexToggle.classList.contains('active') : true;
    const caseSensitive = caseToggle ? caseToggle.classList.contains('active') : false;
    const matchWholeWord = wholeWordToggle ? wholeWordToggle.classList.contains('active') : false;

    // Try to use filterText as regex if enabled, fall back to string contains if invalid
    let useRegex = false;
    let regex = null;
    
    if (filterText && matchWholeWord) {
        // Whole word matching always uses regex
        try {
            const flags = caseSensitive ? '' : 'i';
            let pattern = filterText;
            
            // If not in regex mode, escape special characters
            if (!useRegexMode) {
                pattern = filterText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            }
            
            // Add word boundaries
            pattern = `\\b${pattern}\\b`;
            regex = new RegExp(pattern, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    } else if (filterText && useRegexMode) {
        try {
            const flags = caseSensitive ? '' : 'i';
            regex = new RegExp(filterText, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    }

    const columnStates = gridInstance.getColumnDefs().map(col => {
        const headerName = col.headerName || col.field;
        
        // Check if column matches filter by visible header name
        let matchesFilter = true; // Default to true when filterText is empty
        
        if (filterText) {
            if (matchWholeWord && !useRegexMode) {
                // For non-regex whole word: exact match only
                if (caseSensitive) {
                    matchesFilter = headerName === filterText;
                } else {
                    matchesFilter = headerName.toLowerCase() === filterText.toLowerCase();
                }
            } else if (useRegex && regex) {
                matchesFilter = regex.test(headerName);
            } else {
                const searchText = caseSensitive ? filterText : filterText.toLowerCase();
                const columnText = caseSensitive ? headerName : headerName.toLowerCase();
                matchesFilter = columnText.includes(searchText);
            }
        }
        
        return {
            ...col,
            hide: !columnChecked[col.field] || !matchesFilter
        };
    });

    if (enableColumnQuickFilter) {
        gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
    }
}

function toggleAutofitOnLoad() {
    const toggle = document.getElementById('autofit-onload-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        enableAutofitOnLoad = toggle.classList.contains('active');
        console.log('Autofit on load:', enableAutofitOnLoad);
    }
}

function toggleQuickFilter() {
    const toggle = document.getElementById('quick-filter-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        enableColumnQuickFilter = toggle.classList.contains('active');
        console.log('Column quick filter:', enableColumnQuickFilter);
        
        // Reapply column filter to show/hide columns based on new setting
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function toggleRegexMode() {
    const regexToggle = document.getElementById('column-regex-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    
    if (regexToggle) {
        regexToggle.classList.toggle('active');
        const regexEnabled = regexToggle.classList.contains('active');
        
        // Disable whole word toggle when regex is enabled
        if (wholeWordToggle) {
            if (regexEnabled) {
                wholeWordToggle.classList.add('disabled');
                wholeWordToggle.classList.remove('active');
            } else {
                wholeWordToggle.classList.remove('disabled');
            }
        }
    }
    
    // Reapply filter
    const columnSearch = document.getElementById('column-search');
    if (columnSearch) {
        filterColumnList(columnSearch.value);
    }
}

/**
 * After applyUserOptions (or initial HTML) sets the regex toggle, sync dependent UI
 * (whole-word disabled when regex is on) and re-run the column search — without toggling regex.
 * Calling toggleRegexMode() here used to flip the saved setting (e.g. columnFilterRegex: true became off).
 */
function syncRegexModeUiFromToggle() {
    const regexToggle = document.getElementById('column-regex-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const regexEnabled = regexToggle && regexToggle.classList.contains('active');
    if (wholeWordToggle) {
        if (regexEnabled) {
            wholeWordToggle.classList.add('disabled');
            wholeWordToggle.classList.remove('active');
        } else {
            wholeWordToggle.classList.remove('disabled');
        }
    }
    const columnSearch = document.getElementById('column-search');
    if (columnSearch) {
        filterColumnList(columnSearch.value);
    }
}

function toggleCaseSensitive() {
    const toggle = document.getElementById('column-case-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        
        // Reapply filter
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function toggleWholeWord() {
    const toggle = document.getElementById('column-wholeword-toggle');
    const regexToggle = document.getElementById('column-regex-toggle');
    
    // Don't toggle if disabled (when regex is on)
    if (toggle && !toggle.classList.contains('disabled')) {
        toggle.classList.toggle('active');
        
        // Reapply filter
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function getCurrentGridSettings() {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return null;
    }

    // Collect current state
    const settings = {
        title: "Grid Settings",
        userOptions: {
            enableColumnQuickFilter: enableColumnQuickFilter,
            enableAutofitOnLoad: enableAutofitOnLoad,
            rowFilterText: document.getElementById('row-search')?.value || '',
            columnFilterText: document.getElementById('column-search')?.value || '',
            columnFilterRegex: document.getElementById('column-regex-toggle')?.classList.contains('active') || false,
            columnFilterCaseSensitive: document.getElementById('column-case-toggle')?.classList.contains('active') || false,
            columnFilterWholeWord: document.getElementById('column-wholeword-toggle')?.classList.contains('active') || false,
            visibleColumns: undefined,
            columnFilters: undefined
        }
    };

    // Add visible columns
    const visibleCols = [];
    const checkboxes = document.querySelectorAll("#column-controls input[type='checkbox']");
    checkboxes.forEach(checkbox => {
        if (checkbox.checked && checkbox.dataset.column) {
            visibleCols.push(checkbox.dataset.column);
        }
    });
    if (visibleCols.length > 0 && visibleCols.length < gridData.headers.length) {
        settings.userOptions.visibleColumns = visibleCols;
        // Save includeHiddenColumns setting (preserves user's preference)
        settings.userOptions.includeHiddenColumns = includeHiddenColumns;
    }

    // Add AG Grid column filters if any exist
    const filterModel = gridInstance.getFilterModel();
    if (filterModel && Object.keys(filterModel).length > 0) {
        settings.userOptions.columnFilters = filterModel;
    }

    // Add gridOptions if there are custom columnDefs
    if (gridOptions && gridOptions.columnDefs) {
        const hasCustomDefs = gridOptions.columnDefs.some(col => 
            !col.colId && (col.headerName !== col.field || col.sortable !== undefined || col.cellClassRules || 
            col.width || col.editable !== undefined || col.resizable !== undefined || col.cellDataType || col._valueGetterString)
        );
        if (hasCustomDefs) {
            settings.gridOptions = {
                columnDefs: gridOptions.columnDefs
                    .filter(col => !col.colId)  // Skip transient copied columns (they have colId)
                    .map(col => {
                        const def = { field: col.field };
                        if (col.headerName !== col.field) {
                            def.headerName = col.headerName;
                        }
                        if (col.width) {
                            def.width = col.width;
                        }
                        if (col.sortable !== undefined) {
                            def.sortable = col.sortable;
                        }
                        if (col.editable !== undefined) {
                            def.editable = col.editable;
                        }
                        if (col.resizable !== undefined) {
                            def.resizable = col.resizable;
                        }
                        if (col.cellDataType) {
                            def.cellDataType = col.cellDataType;
                        }
                        // Export valueGetter formula
                        if (col._valueGetterString) {
                            def.valueGetter = col._valueGetterString;
                        }
                        // Use string version if available, otherwise try to serialize the function version
                        if (col._cellClassRulesStrings) {
                            def.cellClassRules = col._cellClassRulesStrings;
                        } else if (col.cellClassRules && typeof col.cellClassRules === 'object') {
                            // If we only have functions, we can't serialize them, so skip
                            const firstValue = Object.values(col.cellClassRules)[0];
                            if (typeof firstValue === 'string') {
                                def.cellClassRules = col.cellClassRules;
                            }
                        }
                        return def;
                    })
            };
        }
    }

    return settings;
}

function loadSettingsFromFile() {
    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to handle file picker
        vscode.postMessage({ command: 'loadGridSettings' });
    } else {
        // In standalone mode, use file input
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (file) {
                readFileContent(file, content => {
                    try {
                        const settings = JSON.parse(content);
                        
                        // Apply user options
                        if (settings.userOptions) {
                            applyUserOptions(settings.userOptions);
                        }
                        
                        // Merge grid options with defaults
                        const mergedGridOptions = settings.gridOptions 
                            ? deepMerge({ ...DEFAULT_USER_GRID_OPTIONS }, settings.gridOptions)
                            : DEFAULT_USER_GRID_OPTIONS;
                        
                        createGrid(gridData, mergedGridOptions);
                        
                        syncRegexModeUiFromToggle();
                        
                        console.log('Loaded settings from file:', settings);
                    } catch (error) {
                        console.error('Failed to parse settings file:', error);
                        alert('Failed to parse settings file: ' + error.message);
                    }
                });
            }
        };
        input.click();
    }
}

function copySettingsToClipboard() {
    const settings = getCurrentGridSettings();
    if (!settings) {
        return;
    }

    const json = JSON.stringify(settings, null, 2);

    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to copy to clipboard
        vscode.postMessage({ 
            command: 'copyToClipboard', 
            data: { text: json } 
        });
        console.log('Copied settings to clipboard');
    } else {
        // In standalone mode, use navigator.clipboard API
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(json).then(() => {
                console.log('Copied settings to clipboard');
                alert('Settings copied to clipboard!');
            }).catch(err => {
                console.error('Failed to copy to clipboard:', err);
                alert('Failed to copy to clipboard: ' + err.message);
            });
        } else {
            // Fallback for older browsers
            const textarea = document.createElement('textarea');
            textarea.value = json;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                document.execCommand('copy');
                console.log('Copied settings to clipboard');
                alert('Settings copied to clipboard!');
            } catch (err) {
                console.error('Failed to copy to clipboard:', err);
                alert('Failed to copy to clipboard: ' + err.message);
            }
            document.body.removeChild(textarea);
        }
    }
}

function saveSettingsToFile() {
    const settings = getCurrentGridSettings();
    if (!settings) {
        return;
    }

    const json = JSON.stringify(settings, null, 2);

    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to handle save dialog
        vscode.postMessage({ 
            command: 'saveGridSettings', 
            data: { settings: settings } 
        });
    } else {
        // In standalone mode, trigger download
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'grid-settings.json';
        a.click();
        URL.revokeObjectURL(url);
        console.log('Saved settings to file');
    }
}

function showContextMenu(x, y, columnId = null) {
    const menu = document.getElementById('grid-context-menu');
    if (!menu) {
        return;
    }

    // Store which column was clicked
    contextMenuColumn = columnId;

    // Update "Plot Selected" menu item state
    const plotMenuItem = document.getElementById('context-plot-selected');
    if (plotMenuItem) {
        if (selectedColumns.size === 0) {
            plotMenuItem.classList.add('disabled');
        } else {
            plotMenuItem.classList.remove('disabled');
        }
    }

    // Update "Edit Column Settings" menu item state
    const editColumnItem = document.getElementById('context-edit-column');
    if (editColumnItem) {
        if (columnId) {
            editColumnItem.classList.remove('disabled');
        } else {
            editColumnItem.classList.add('disabled');
        }
    }
    
    // Update "Delete Column" menu item state
    const deleteColumnItem = document.getElementById('context-delete-column');
    if (deleteColumnItem) {
        if (columnId) {
            // Check if it's a deletable column (has colId or valueGetter)
            const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === columnId);
            const isDeletable = colDef && (colDef.colId || colDef._valueGetterString);
            
            if (isDeletable) {
                deleteColumnItem.classList.remove('disabled');
            } else {
                deleteColumnItem.classList.add('disabled');
            }
        } else {
            deleteColumnItem.classList.add('disabled');
        }
    }

    // Position and show menu
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.display = 'block';
}

function hideContextMenu() {
    const menu = document.getElementById('grid-context-menu');
    if (menu) {
        menu.style.display = 'none';
    }
}

function selectAllVisibleColumns() {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    // Get all columns that are currently visible in the grid
    const visibleColumns = gridInstance.getAllDisplayedColumns();
    
    // Get all column checkboxes that are visible in the sidebar (not filtered)
    const visibleSidebarColumns = [];
    document.querySelectorAll("#column-controls .column-toggle").forEach(div => {
        if (div.style.display !== "none" && div.dataset.column) {
            const checkbox = div.querySelector("input[type='checkbox']");
            if (checkbox && checkbox.checked) {
                visibleSidebarColumns.push(div.dataset.column);
            }
        }
    });

    // Select only columns that are both visible in grid AND sidebar
    visibleColumns.forEach(col => {
        const colId = col.getColId();
        if (visibleSidebarColumns.includes(colId)) {
            selectedColumns.add(colId);
        }
    });

    // Update UI for all selected columns
    updateColumnSelectionUI();
    togglePlotButton();
}

function clearSelectedColumns() {
    selectedColumns.clear();
    
    // Update UI to remove all highlights
    updateColumnSelectionUI();
    togglePlotButton();
}

function updateColumnSelectionUI() {
    // Update header cells
    const headerCells = document.querySelectorAll(".ag-header-cell");
    headerCells.forEach(cell => {
        const colId = cell.getAttribute("col-id");
        const isSelected = selectedColumns.has(colId);
        cell.classList.toggle("selected-header", isSelected);
    });

    // Update sidebar labels
    document.querySelectorAll("#column-controls input[type='checkbox']").forEach(checkbox => {
        const colId = checkbox.dataset.column;
        const label = checkbox.nextElementSibling;
        if (label && label.tagName === "LABEL") {
            label.classList.toggle("selected-label", selectedColumns.has(colId));
        }
    });
}

function openColumnSettingsEditor() {
    if (!contextMenuColumn) {
        console.error("No column selected for editing");
        return;
    }

    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        console.error("Column definition not found:", contextMenuColumn);
        return;
    }

    // Get column display name
    const columnName = colDef.headerName || colDef.field;
    
    // Set modal title
    document.getElementById('column-settings-title').textContent = `Edit Column: ${columnName}`;
    
    // Populate field dropdown with available data columns
    const fieldSelect = document.getElementById('col-field');
    fieldSelect.innerHTML = '';
    
    // Get all unique fields from the grid data
    const dataColumns = new Set();
    if (gridData && gridData.headers) {
        gridData.headers.forEach(header => dataColumns.add(header));
    } else if (gridData && gridData.data && gridData.data.length > 0) {
        Object.keys(gridData.data[0]).forEach(key => dataColumns.add(key));
    }
    
    // Add current field if it doesn't exist in data (computed column)
    if (colDef.field && !dataColumns.has(colDef.field)) {
        const option = document.createElement('option');
        option.value = colDef.field;
        option.textContent = `${colDef.field} (computed)`;
        fieldSelect.appendChild(option);
    }
    
    // Add all data columns (sorted alphabetically)
    Array.from(dataColumns).sort().forEach(field => {
        const option = document.createElement('option');
        option.value = field;
        option.textContent = field;
        if (field === colDef.field) {
            option.selected = true;
        }
        fieldSelect.appendChild(option);
    });
    
    // Populate Properties tab
    const headerNameInput = document.getElementById('col-header-name');
    headerNameInput.value = colDef.headerName || colDef.field;
    document.getElementById('col-width').value = colDef.width || '';
    
    // Get defaults from grid options
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    
    // Use column-specific value if set, otherwise use grid default
    document.getElementById('col-sortable').checked = colDef.sortable !== undefined ? colDef.sortable : defaultSortable;
    document.getElementById('col-editable').checked = colDef.editable !== undefined ? colDef.editable : defaultEditable;
    document.getElementById('col-resizable').checked = colDef.resizable !== undefined ? colDef.resizable : defaultResizable;
    document.getElementById('col-data-type').value = colDef.cellDataType || '';
    
    // Track the current field value for auto-sync logic
    let currentFieldValue = fieldSelect.value;
    
    // Update header name when field dropdown changes
    fieldSelect.addEventListener('change', function() {
        // Only auto-update if the header name still matches the current field (hasn't been manually customized)
        if (headerNameInput.value === currentFieldValue) {
            headerNameInput.value = this.value;
        }
        currentFieldValue = this.value;
    });
    
    // Handle valueGetter (convert function back to string if needed)
    const valueGetterTextarea = document.getElementById('col-value-getter');
    if (colDef._valueGetterString) {
        valueGetterTextarea.value = colDef._valueGetterString;
    } else if (colDef.valueGetter && typeof colDef.valueGetter === 'string') {
        valueGetterTextarea.value = colDef.valueGetter;
    } else {
        valueGetterTextarea.value = '';
    }
    
    // Populate Class Rules tab
    const rulesList = document.getElementById('rules-list');
    rulesList.innerHTML = '';
    
    // Use string version if available, otherwise try to use the rules directly
    const currentRules = colDef._cellClassRulesStrings || colDef.cellClassRules || {};
    const rulesEntries = Object.entries(currentRules);
    
    // Only add existing rules (no default rules)
    rulesEntries.forEach(([className, expression]) => {
        // Only add if expression is a string (skip functions)
        if (typeof expression === 'string') {
            addRuleToEditor(className, expression);
        }
    });
    
    // Switch to properties tab by default
    switchTab('properties');
    
    // Show modal
    document.getElementById('column-settings-modal').style.display = 'flex';
    
    // Update preview
    debouncedUpdateRulesPreview();
}

function closeColumnSettingsEditor() {
    document.getElementById('column-settings-modal').style.display = 'none';
    contextMenuColumn = null;
}

function switchTab(tabName) {
    // Update tab buttons
    document.querySelectorAll('.modal-tab').forEach(tab => {
        if (tab.dataset.tab === tabName) {
            tab.classList.add('active');
        } else {
            tab.classList.remove('active');
        }
    });
    
    // Update tab content
    document.querySelectorAll('.tab-content').forEach(content => {
        if (content.id === `tab-${tabName}`) {
            content.classList.add('active');
        } else {
            content.classList.remove('active');
        }
    });
}

function addNewRule() {
    addRuleToEditor('', '');
    debouncedUpdateRulesPreview();
}

function addRuleToEditor(className, expression) {
    const rulesList = document.getElementById('rules-list');
    
    const ruleItem = document.createElement('div');
    ruleItem.className = 'rule-item';
    
    // Color preview
    const colorPreview = document.createElement('div');
    colorPreview.className = 'color-preview';
    colorPreview.dataset.className = className;
    updateColorPreview(colorPreview, className);
    
    // Class name dropdown
    const classSelect = document.createElement('select');
    classSelect.style.flex = '0 0 160px';
    classSelect.style.background = 'var(--vscode-input-background, #3c3c3c)';
    classSelect.style.color = 'var(--vscode-input-foreground, #cccccc)';
    classSelect.style.border = '1px solid var(--vscode-input-border, #454545)';
    classSelect.style.borderRadius = '3px';
    classSelect.style.padding = '4px 8px';
    classSelect.style.fontSize = '12px';
    
    // Group classes by unique styles and create options
    const uniqueStyles = Object.values(availableCellClasses);
    const sortedGroups = uniqueStyles.sort((a, b) => a.names[0].localeCompare(b.names[0]));
    
    sortedGroups.forEach(group => {
        const primaryName = group.names[0];
        const displayName = group.names.length > 1 
            ? `${primaryName} (${group.names.slice(1).join(', ')})`
            : primaryName;
        
        const option = document.createElement('option');
        option.value = primaryName;
        option.textContent = displayName;
        option.dataset.allNames = JSON.stringify(group.names);
        
        // Add visual indicator using background color
        const bgColor = group.style.backgroundColor || 'transparent';
        option.style.background = bgColor;
        option.style.color = group.style.color || '#cccccc';
        option.style.fontWeight = group.style.fontWeight || 'normal';
        
        if (group.names.includes(className)) {
            option.selected = true;
        }
        
        classSelect.appendChild(option);
    });
    
    // Add custom option
    const customOption = document.createElement('option');
    customOption.value = '__custom__';
    customOption.textContent = '-- Custom Class --';
    if (!className || !Object.values(availableCellClasses).some(g => g.names.includes(className))) {
        customOption.selected = true;
    }
    classSelect.appendChild(customOption);
    
    // Custom class input (hidden by default)
    const customInput = document.createElement('input');
    customInput.type = 'text';
    customInput.placeholder = 'custom-class-name';
    customInput.value = className && classSelect.value === '__custom__' ? className : '';
    customInput.style.flex = '0 0 140px';
    customInput.style.display = classSelect.value === '__custom__' ? 'block' : 'none';
    customInput.style.background = 'var(--vscode-input-background, #3c3c3c)';
    customInput.style.color = 'var(--vscode-input-foreground, #cccccc)';
    customInput.style.border = '1px solid var(--vscode-input-border, #454545)';
    customInput.style.borderRadius = '3px';
    customInput.style.padding = '4px 8px';
    customInput.style.fontSize = '12px';
    customInput.style.fontFamily = "'Consolas', 'Monaco', monospace";
    
    classSelect.onchange = () => {
        if (classSelect.value === '__custom__') {
            customInput.style.display = 'block';
            classSelect.style.display = 'none';
        } else {
            customInput.style.display = 'none';
            classSelect.style.display = 'block';
        }
        const selectedClass = classSelect.value === '__custom__' ? customInput.value : classSelect.value;
        colorPreview.dataset.className = selectedClass;
        updateColorPreview(colorPreview, selectedClass);
        debouncedUpdateRulesPreview();
    };
    
    customInput.oninput = () => {
        colorPreview.dataset.className = customInput.value;
        updateColorPreview(colorPreview, customInput.value);
        debouncedUpdateRulesPreview();
    };
    
    // Add "switch to custom" button next to dropdown
    const switchBtn = document.createElement('span');
    switchBtn.className = 'codicon codicon-edit';
    switchBtn.title = 'Use custom class name';
    switchBtn.style.cursor = 'pointer';
    switchBtn.style.padding = '4px';
    switchBtn.style.color = '#999';
    switchBtn.style.display = classSelect.value === '__custom__' ? 'none' : 'inline-block';
    switchBtn.onclick = () => {
        classSelect.value = '__custom__';
        classSelect.style.display = 'none';
        customInput.style.display = 'block';
        switchBtn.style.display = 'none';
        customInput.focus();
    };
    
    // Expression input
    const exprInput = document.createElement('input');
    exprInput.type = 'text';
    exprInput.placeholder = 'value > 100 && value < 200';
    exprInput.value = expression;
    exprInput.style.background = 'var(--vscode-input-background, #3c3c3c)';
    exprInput.style.color = 'var(--vscode-input-foreground, #cccccc)';
    exprInput.style.border = '1px solid var(--vscode-input-border, #454545)';
    exprInput.style.borderRadius = '3px';
    exprInput.style.padding = '4px 8px';
    exprInput.style.fontSize = '12px';
    exprInput.style.fontFamily = "'Consolas', 'Monaco', monospace";
    exprInput.oninput = () => debouncedUpdateRulesPreview();
    
    // Delete button
    const deleteBtn = document.createElement('span');
    deleteBtn.className = 'delete-btn codicon codicon-trash';
    deleteBtn.title = 'Delete rule';
    deleteBtn.onclick = () => {
        ruleItem.remove();
        debouncedUpdateRulesPreview();
    };
    
    ruleItem.appendChild(colorPreview);
    ruleItem.appendChild(classSelect);
    ruleItem.appendChild(customInput);
    ruleItem.appendChild(switchBtn);
    ruleItem.appendChild(exprInput);
    ruleItem.appendChild(deleteBtn);
    rulesList.appendChild(ruleItem);
}

function updateColorPreview(previewElement, className) {
    // Get computed style for this class
    const testDiv = document.createElement('div');
    testDiv.className = className;
    testDiv.style.display = 'none';
    document.body.appendChild(testDiv);
    const style = window.getComputedStyle(testDiv);
    previewElement.style.backgroundColor = style.backgroundColor || '#3c3c3c';
    previewElement.style.color = style.color || '#cccccc';
    document.body.removeChild(testDiv);
}

function updateRulesPreview() {
    if (!contextMenuColumn || !gridInstance) {
        return;
    }

    const preview = document.getElementById('rules-preview');
    const ruleItems = document.querySelectorAll('#rules-list .rule-item');
    
    // Collect all rules
    const rules = {};
    let hasValidRules = false;
    ruleItems.forEach(item => {
        const classSelect = item.querySelector('select');
        const customInput = item.querySelector('input[placeholder="custom-class-name"]');
        const exprInput = item.querySelector('input[placeholder*="value"]');
        
        let className = '';
        if (classSelect && classSelect.value === '__custom__') {
            className = customInput.value;
        } else if (classSelect) {
            className = classSelect.value;
        }
        
        if (className && exprInput.value) {
            rules[className] = exprInput.value;
            hasValidRules = true;
        }
    });
    
    if (!hasValidRules) {
        preview.textContent = 'No rules defined';
        return;
    }
    
    // Test rules against column data
    const matchingCounts = {};
    let totalCells = 0;
    
    // Pre-compile rule functions once for efficiency
    const compiledRules = {};
    for (const [className, expr] of Object.entries(rules)) {
        try {
            compiledRules[className] = Function('params', 'value', `return ${expr}`);
        } catch (e) {
            // Skip invalid expressions
        }
    }
    
    // Sample up to 10000 rows for preview performance
    const MAX_PREVIEW_ROWS = 10000;
    let sampled = false;
    
    gridInstance.forEachNode((node) => {
        if (totalCells >= MAX_PREVIEW_ROWS) {
            sampled = true;
            return;
        }
        if (node.data && node.data[contextMenuColumn] !== undefined) {
            totalCells++;
            const value = node.data[contextMenuColumn];
            
            for (const [className, fn] of Object.entries(compiledRules)) {
                try {
                    if (fn({ value, data: node.data }, value)) {
                        matchingCounts[className] = (matchingCounts[className] || 0) + 1;
                    }
                } catch (e) {
                    // Invalid expression
                }
            }
        }
    });
    
    // Display counts
    if (Object.keys(matchingCounts).length > 0) {
        const lines = Object.entries(matchingCounts).map(([className, count]) => 
            `${className}: ${count} / ${totalCells} cells`
        );
        if (sampled) {
            lines.push(`<em>(sampled first ${MAX_PREVIEW_ROWS.toLocaleString()} rows)</em>`);
        }
        preview.innerHTML = lines.join('<br>');
    } else {
        preview.textContent = sampled ? `No matches in first ${MAX_PREVIEW_ROWS.toLocaleString()} rows` : 'No cells match any rules';
    }
}

function debouncedUpdateRulesPreview() {
    clearTimeout(_rulesPreviewTimer);
    _rulesPreviewTimer = setTimeout(updateRulesPreview, RULES_PREVIEW_DEBOUNCE_MS);
}

function saveColumnSettings() {
    if (!contextMenuColumn || !gridInstance) {
        closeColumnSettingsEditor();
        return;
    }

    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        closeColumnSettingsEditor();
        return;
    }
    
    // Save properties from Properties tab
    const newField = document.getElementById('col-field').value;
    const headerName = document.getElementById('col-header-name').value.trim();
    const width = document.getElementById('col-width').value.trim();
    const valueGetterText = document.getElementById('col-value-getter').value.trim();
    const sortable = document.getElementById('col-sortable').checked;
    const editable = document.getElementById('col-editable').checked;
    const resizable = document.getElementById('col-resizable').checked;
    const dataType = document.getElementById('col-data-type').value;
    
    // Track if field changed for sidebar update later
    const oldField = colDef.field;
    const fieldChanged = newField && newField !== oldField;
    
    // Update field if changed
    if (fieldChanged) {
        // If changing field and no colId exists, set one to preserve identity
        if (!colDef.colId) {
            colDef.colId = contextMenuColumn;
        }
        colDef.field = newField;
    }
    
    // Update header name
    if (headerName && headerName !== colDef.field) {
        colDef.headerName = headerName;
    } else if (headerName === colDef.field) {
        delete colDef.headerName;
    }
    
    // Update width
    if (width) {
        colDef.width = parseInt(width, 10);
    } else {
        delete colDef.width;
    }
    
    // Update valueGetter
    if (valueGetterText) {
        colDef._valueGetterString = valueGetterText;
        // Create function from string
        try {
            colDef.valueGetter = new Function('params', `return ${valueGetterText}`);
        } catch (e) {
            console.error('Invalid valueGetter expression:', e);
            alert('Invalid formula syntax. Please check your JavaScript expression.');
            return;
        }
    } else {
        delete colDef.valueGetter;
        delete colDef._valueGetterString;
    }
    
    // Get defaults from grid options
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    
    // Update sortable - only set if different from default
    if (sortable !== defaultSortable) {
        colDef.sortable = sortable;
    } else {
        delete colDef.sortable;
    }
    
    // Update editable - only set if different from default
    if (editable !== defaultEditable) {
        colDef.editable = editable;
    } else {
        delete colDef.editable;
    }
    
    // Update resizable - only set if different from default
    if (resizable !== defaultResizable) {
        colDef.resizable = resizable;
    } else {
        delete colDef.resizable;
    }
    
    // Update data type
    if (dataType) {
        colDef.cellDataType = dataType;
    } else {
        delete colDef.cellDataType;
    }
    
    // Collect all rules from Class Rules tab
    const ruleItems = document.querySelectorAll('#rules-list .rule-item');
    const rules = {};
    
    ruleItems.forEach(item => {
        const classSelect = item.querySelector('select');
        const customInput = item.querySelector('input[placeholder="custom-class-name"]');
        const exprInput = item.querySelector('input[placeholder*="value"]');
        
        let className = '';
        if (classSelect.value === '__custom__') {
            className = customInput.value;
        } else {
            className = classSelect.value;
        }
        
        if (className && exprInput.value) {
            rules[className] = exprInput.value;
        }
    });
    
    // Update cell class rules
    if (Object.keys(rules).length > 0) {
        // Store original string expressions for serialization
        colDef._cellClassRulesStrings = rules;
        // Convert string expressions to functions for AG Grid
        colDef.cellClassRules = buildCellClassRules(rules);
    } else {
        delete colDef.cellClassRules;
        delete colDef._cellClassRulesStrings;
    }
    
    // Update the grid with new column definitions
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs);
    
    // Force refresh to apply changes
    gridInstance.refreshCells({ force: true });
    
    // If field was changed, recreate sidebar to reflect new structure
    if (fieldChanged) {
        // Update xAxisColumn if it was pointing to this column (could be via oldField or colId)
        const colIdentifier = colDef.colId || oldField;
        if (xAxisColumn === oldField || xAxisColumn === colIdentifier) {
            xAxisColumn = newField;
        }
        createSidebarControls(gridOptions.columnDefs);
        // Set the X-axis dropdown to the correct value after recreation
        document.getElementById('x-axis-select').value = xAxisColumn;
    } else {
        // Update sidebar labels and X-axis dropdown if header name changed
        const colIdentifier = colDef.colId || colDef.field;
        const checkbox = document.getElementById(`col-${colIdentifier}`);
        if (checkbox) {
            const label = checkbox.nextElementSibling;
            if (label) {
                label.textContent = colDef.headerName || colDef.field;
            }
        }
        
        // Update X-axis dropdown option text
        const xAxisSelect = document.getElementById('x-axis-select');
        if (xAxisSelect) {
            const option = Array.from(xAxisSelect.options).find(opt => opt.value === colDef.field);
            if (option) {
                option.textContent = colDef.headerName || colDef.field;
            }
        }
    }
    
    console.log('Saved column settings for', contextMenuColumn, colDef);
    closeColumnSettingsEditor();
}

function copyColumn() {
    if (!contextMenuColumn || !gridInstance) {
        return;
    }
    
    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        console.error("Column definition not found:", contextMenuColumn);
        return;
    }
    
    // Create a unique ID for the copy (used internally, but field stays same)
    let copyNumber = 1;
    let newId = `${contextMenuColumn}_view${copyNumber}`;
    while (gridOptions.columnDefs?.some(c => (c.colId || c.field) === newId)) {
        copyNumber++;
        newId = `${contextMenuColumn}_view${copyNumber}`;
    }
    
    // Create copy of column definition with same field (references same data)
    const newColDef = {
        colId: newId,  // Unique identifier for AG Grid
        field: colDef.field,  // Same field = same data source
        headerName: `${colDef.headerName || colDef.field} (Copy ${copyNumber})`,
        width: colDef.width,
        sortable: colDef.sortable,
        editable: colDef.editable,
        resizable: colDef.resizable,
        cellDataType: colDef.cellDataType
    };
    
    // Copy valueGetter if present
    if (colDef._valueGetterString) {
        newColDef._valueGetterString = colDef._valueGetterString;
        newColDef.valueGetter = colDef.valueGetter;
    }
    
    // Copy cell class rules if present
    if (colDef._cellClassRulesStrings) {
        newColDef._cellClassRulesStrings = { ...colDef._cellClassRulesStrings };
        newColDef.cellClassRules = buildCellClassRules(newColDef._cellClassRulesStrings);
    }
    
    // Insert after the original column
    const originalIndex = gridOptions.columnDefs.findIndex(c => (c.colId || c.field) === contextMenuColumn);
    gridOptions.columnDefs.splice(originalIndex + 1, 0, newColDef);
    
    // Update the grid
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs);
    
    // Recreate sidebar to include new column
    createSidebarControls(gridOptions.columnDefs);
    
    // Select the new column (use colId for identification)
    selectedColumns.add(newId);
    updateColumnSelectionUI();
    
    console.log('Copied column:', contextMenuColumn, '→', newId, '(field:', colDef.field, ')');
}

function insertCustomColumn() {
    if (!gridInstance) {
        return;
    }
    
    // Find a unique field name
    let columnNumber = 1;
    let newField = 'CustomColumn';
    while (gridOptions.columnDefs?.some(c => c.field === newField)) {
        columnNumber++;
        newField = `CustomColumn${columnNumber}`;
    }
    
    // Get defaults from grid options
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    
    // Create new custom column definition with grid defaults
    const newColDef = {
        field: newField,
        headerName: newField,
        sortable: defaultSortable,
        editable: defaultEditable,
        resizable: defaultResizable,
        _valueGetterString: '0',  // Default formula
        valueGetter: new Function('params', 'return 0')
    };
    
    // Insert at the end or after context menu column
    if (contextMenuColumn) {
        const originalIndex = gridOptions.columnDefs.findIndex(c => (c.colId || c.field) === contextMenuColumn);
        gridOptions.columnDefs.splice(originalIndex + 1, 0, newColDef);
    } else {
        gridOptions.columnDefs.push(newColDef);
    }
    
    // Update the grid
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs);
    
    // Recreate sidebar to include new column
    createSidebarControls(gridOptions.columnDefs);
    
    // Select the new column
    selectedColumns.add(newField);
    updateColumnSelectionUI();
    togglePlotButton();
    
    // Open settings editor for the new column
    contextMenuColumn = newField;
    openColumnSettingsEditor();
    
    console.log('Inserted custom column:', newField);
}

function deleteColumn() {
    if (!contextMenuColumn || !gridInstance) {
        return;
    }
    
    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        console.error("Column definition not found:", contextMenuColumn);
        return;
    }
    
    // Check if it's a data column (has no colId and no valueGetter)
    if (!colDef.colId && !colDef._valueGetterString) {
        alert('Cannot delete data columns. Only computed or copied columns can be deleted.');
        return;
    }
    
    const columnName = colDef.headerName || colDef.field;
    if (!confirm(`Delete column "${columnName}"?`)) {
        return;
    }
    
    // Remove from column definitions
    const colIndex = gridOptions.columnDefs.findIndex(c => (c.colId || c.field) === contextMenuColumn);
    if (colIndex !== -1) {
        gridOptions.columnDefs.splice(colIndex, 1);
    }
    
    // Update the grid
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs);
    
    // Remove from selected columns if selected
    selectedColumns.delete(contextMenuColumn);
    
    // If this was the X-axis column, reset to first column
    if (xAxisColumn === contextMenuColumn) {
        if (gridOptions.columnDefs.length > 0) {
            xAxisColumn = gridOptions.columnDefs[0].field;
        }
    }
    
    // Recreate sidebar to remove deleted column
    createSidebarControls(gridOptions.columnDefs);
    
    // Update selection UI
    updateColumnSelectionUI();
    togglePlotButton();
    
    console.log('Deleted column:', contextMenuColumn);
}

function filterColumnList(searchText) {
    // Check if regex is enabled
    const regexToggle = document.getElementById('column-regex-toggle');
    const caseToggle = document.getElementById('column-case-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const useRegexMode = regexToggle ? regexToggle.classList.contains('active') : true;
    const caseSensitive = caseToggle ? caseToggle.classList.contains('active') : false;
    const matchWholeWord = wholeWordToggle ? wholeWordToggle.classList.contains('active') : false;

    // Try to use searchText as regex if enabled, fall back to string contains if invalid
    let useRegex = false;
    let regex = null;
    
    if (searchText && matchWholeWord) {
        // Whole word matching always uses regex
        try {
            const flags = caseSensitive ? '' : 'i';
            let pattern = searchText;
            
            // If not in regex mode, escape special characters
            if (!useRegexMode) {
                pattern = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            }
            
            // Add word boundaries
            pattern = `\\b${pattern}\\b`;
            regex = new RegExp(pattern, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    } else if (searchText && useRegexMode) {
        try {
            const flags = caseSensitive ? '' : 'i';
            regex = new RegExp(searchText, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    }

    document.querySelectorAll(".column-toggle").forEach(div => {
        if (div.dataset.column) {
            const label = div.querySelector("label");
            const columnLabel = label ? label.textContent : "";
            
            // Show if search matches the visible label text
            let matches = true; // Default to true when searchText is empty
            
            if (searchText) {
                if (matchWholeWord && !useRegexMode) {
                    // For non-regex whole word: exact match only
                    if (caseSensitive) {
                        matches = columnLabel === searchText;
                    } else {
                        matches = columnLabel.toLowerCase() === searchText.toLowerCase();
                    }
                } else if (useRegex && regex) {
                    matches = regex.test(columnLabel);
                } else {
                    const searchStr = caseSensitive ? searchText : searchText.toLowerCase();
                    const columnStr = caseSensitive ? columnLabel : columnLabel.toLowerCase();
                    matches = columnStr.includes(searchStr);
                }
            }
            div.style.display = matches ? "flex" : "none";
        }
    });
    filterGridColumns(searchText);
}

// Autofit visible columns
function autofitVisibleColumns(api = gridInstance) {
    if (api) {
        const allVisibleCols = api.getAllDisplayedColumns();
        api.autoSizeColumns(allVisibleCols.map(col => col.getColId()));
    }
}

// Toggle Sidebar Collapse
let _lastSidebarWidth = null;

function toggleSidebar() {
    const sidebar = document.getElementById("sidebar");
    if (sidebar.classList.contains("collapsed")) {
        sidebar.classList.remove("collapsed");
        if (_lastSidebarWidth) {
            sidebar.style.width = _lastSidebarWidth;
        }
    } else {
        _lastSidebarWidth = sidebar.style.width || sidebar.offsetWidth + 'px';
        sidebar.style.width = '';
        sidebar.classList.add("collapsed");
    }
}

// Sidebar resize handle
(function initSidebarResize() {
    const handle = document.getElementById('sidebar-resize-handle');
    const sidebar = document.getElementById('sidebar');
    if (!handle || !sidebar) return;

    let startX, startWidth;

    handle.addEventListener('mousedown', (e) => {
        startX = e.clientX;
        startWidth = sidebar.offsetWidth;
        handle.classList.add('active');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        const onMouseMove = (e) => {
            const newWidth = startWidth + (e.clientX - startX);
            sidebar.style.width = newWidth + 'px';
        };

        const onMouseUp = () => {
            handle.classList.remove('active');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    });
})();

// Show custom context menu
function showCustomContextMenu(x, y) {
    const columnContextMenu = document.getElementById('columnContextMenu');
    columnContextMenu.style.left = `${x}px`;
    columnContextMenu.style.top = `${y}px`;
    columnContextMenu.style.display = 'block';
}

// Function to enable/disable plot button based on selection
function togglePlotButton() {
    const plotButton = document.getElementById("plot-button");
    plotButton.disabled = selectedColumns.size === 0;  // Enable button only when at least one column is selected
    
    // Also update context menu item state
    const plotMenuItem = document.getElementById('context-plot-selected');
    if (plotMenuItem) {
        if (selectedColumns.size === 0) {
            plotMenuItem.classList.add('disabled');
        } else {
            plotMenuItem.classList.remove('disabled');
        }
    }
}

// Function to handle X-Axis change
function handleXAxisChange(event) {
    xAxisColumn = event.target.value;  // Update X-axis column selection
}

// Function to toggle column selection
function toggleColumnSelection(eventOrField) {
    let colId;
    
    // If triggered by AG Grid event
    if (eventOrField && typeof eventOrField === 'object' && eventOrField.column) {
        colId = eventOrField.column.colId;
    }
    // If triggered manually (e.g., from sidebar label)
    else if (typeof eventOrField === 'string') {
        colId = eventOrField;
    } else {
        console.error("toggleColumnSelection: Unknown event or field", eventOrField);
        return;
    }
    
    if (!colId) {
        return;
    }

    if (selectedColumns.has(colId)) {
        selectedColumns.delete(colId);
    } else {
        selectedColumns.add(colId);
    }

    if (gridInstance) {
        gridInstance.ensureColumnVisible(colId);
    }
    
    // Cache header cells once (could also cache permanently if headers don't change)
    const headerCells = document.querySelectorAll(".ag-header-cell");

    headerCells.forEach(cell => {
        const colId = cell.getAttribute("col-id");
        const isSelected = selectedColumns.has(colId);
        cell.classList.toggle("selected-header", isSelected);
    });

    // Optimize label highlight
    const checkbox = document.querySelector(`#column-controls input[data-column="${colId}"]`);
    if (checkbox?.nextElementSibling?.tagName === "LABEL") {
        checkbox.nextElementSibling.classList.toggle("selected-label", selectedColumns.has(colId));
    }

    // Enable or disable the plot button based on column selection
    togglePlotButton();
}

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

function handleVSCodeMessage(message) {

    if (isVsCodeEnvironment()) {
        switch (message.command) {
            case 'createGrid':
                // Update file info display
                if (message.data.filename) {
                    const el = document.getElementById('file-path-text');
                    el.textContent = message.data.filename;
                    el.title = message.data.filename;
                }
                if (message.data.rowCount !== undefined) {
                    document.getElementById('row-count-text').textContent = message.data.rowCount.toLocaleString();
                }
                if (message.data.userSettings) {
                    message.data.gridOptions = deepMerge(message.data.userSettings.gridOptions, message.data.gridOptions);
                    message.data.userOptions = deepMerge(message.data.userSettings.gridUserOptions, message.data.userOptions);
                }
                applyUserOptions(message.data.userOptions);
                createGrid(message.data.data, message.data.gridOptions);
                if (message.data.statistics) {
                    renderStatistics(message.data.statistics);
                }
                syncRegexModeUiFromToggle();
                break;
            case 'createGridInit': {
                // Progressive loading: create grid with metadata immediately
                _pendingGridInit = message.data;
                _pendingGridInit._loadedRows = 0;
                if (message.data.filename) {
                    const el = document.getElementById('file-path-text');
                    el.textContent = message.data.filename;
                    el.title = message.data.filename;
                }
                if (message.data.totalRows !== undefined) {
                    document.getElementById('row-count-text').textContent = message.data.totalRows.toLocaleString();
                }
                // Show loading indicator
                const loadingEl = document.getElementById('loading-status');
                if (loadingEl) {
                    loadingEl.style.display = 'inline';
                    loadingEl.textContent = `Loading 0 of ${message.data.totalRows.toLocaleString()} rows...`;
                }
                // Prepare grid options and create grid with empty data
                if (_pendingGridInit.userSettings) {
                    _pendingGridInit.gridOptions = deepMerge(_pendingGridInit.userSettings.gridOptions, _pendingGridInit.gridOptions);
                    _pendingGridInit.userOptions = deepMerge(_pendingGridInit.userSettings.gridUserOptions, _pendingGridInit.userOptions);
                }
                applyUserOptions(_pendingGridInit.userOptions);
                createGrid(_pendingGridInit.data, _pendingGridInit.gridOptions);
                syncRegexModeUiFromToggle();
                break;
            }
            case 'createGridChunk': {
                // Progressive loading: append rows to existing grid
                if (_pendingGridInit && gridInstance) {
                    const rows = message.data.rows;
                    gridInstance.applyTransaction({ add: rows });
                    _pendingGridInit._loadedRows += rows.length;
                    const loadingEl = document.getElementById('loading-status');
                    if (loadingEl) {
                        loadingEl.textContent = `Loading ${_pendingGridInit._loadedRows.toLocaleString()} of ${_pendingGridInit.totalRows.toLocaleString()} rows...`;
                    }
                }
                break;
            }
            case 'createGridComplete': {
                // Progressive loading: finalize
                if (_pendingGridInit) {
                    const init = _pendingGridInit;
                    _pendingGridInit = null;
                    const loadingEl = document.getElementById('loading-status');
                    if (loadingEl) {
                        loadingEl.textContent = '';
                        loadingEl.style.display = 'none';
                    }
                    if (init.statistics) {
                        renderStatistics(init.statistics);
                    }
                }
                break;
            }
            case 'triggerPlotSelectedColumns':
                plotSelectedColumns();
                break;
            case 'updateData':
                document.getElementById('data').innerText = message.data;
                break;
            case 'createPlot':
                createPlot(message.data.data, message.data.settings);
                break;
        }
    } else {
        console.error("Unable to handle VSCode messages in local environment");
    }
}

function plotColumns(xAxisColumn, selectedColumns) {

    // Map column identifiers to field names (for data extraction) and display names (for labels)
    const getFieldName = (identifier) => {
        const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === identifier);
        return colDef ? colDef.field : identifier;
    };
    
    const getDisplayName = (identifier) => {
        const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === identifier);
        return colDef ? (colDef.headerName || colDef.field) : identifier;
    };
    
    const xAxisField = getFieldName(xAxisColumn);
    const yAxisFields = selectedColumns.map(col => getFieldName(col));
    
    const xAxisLabel = getDisplayName(xAxisColumn);
    const yAxisLabels = selectedColumns.map(col => getDisplayName(col));
    
    console.log("Plotting columns - X-Axis:", xAxisColumn, "→", xAxisField, "(", xAxisLabel, ")", 
                "Y-Axes:", Array.from(selectedColumns), "→", yAxisFields, "(", yAxisLabels, ")");

    if (isVsCodeEnvironment()) {
        // Get row data from grid if any filters are active OR if any columns are computed
        let dataToPlot = null;
        
        if (gridInstance) {
            // Check if any filters are active
            const filterModel = gridInstance.getFilterModel();
            const hasActiveFilters = Object.keys(filterModel).length > 0;
            
            // Check if any selected columns are computed (custom formulas)
            const allColumnIds = [xAxisColumn, ...selectedColumns];
            const hasComputedColumns = allColumnIds.some(id => {
                const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === id);
                return colDef && colDef._valueGetterString;
            });
            
            if (hasActiveFilters || hasComputedColumns) {
                // Extract only the necessary columns (x + y columns) in a single pass
                const columnsToExtract = [xAxisField, ...yAxisFields];
                const filteredData = [];
                
                gridInstance.forEachNodeAfterFilter((node) => {
                    if (node.data) {
                        // Create object with only the columns needed for plotting
                        const rowData = {};
                        
                        // Get values (works for both data and computed columns)
                        rowData[xAxisField] = getColumnValue(xAxisColumn, node);
                        selectedColumns.forEach((colId, index) => {
                            rowData[yAxisFields[index]] = getColumnValue(colId, node);
                        });
                        
                        filteredData.push(rowData);
                    }
                });
                
                // Extract column types for the selected columns (if available)
                const columnTypes = {};
                if (gridData.columnTypes) {
                    for (const col of columnsToExtract) {
                        if (gridData.columnTypes[col]) {
                            columnTypes[col] = gridData.columnTypes[col];
                        }
                    }
                }
                
                dataToPlot = {
                    headers: columnsToExtract,
                    rowData: filteredData,
                    columnTypes: Object.keys(columnTypes).length > 0 ? columnTypes : undefined
                };
                
                console.log(`Plotting ${filteredData.length} filtered rows with ${columnsToExtract.length} columns (out of ${gridData.rowData.length} total rows)`);
            } else {
                console.log(`Using original file data (no filters or computed columns)`);
            }
        }
        
        vscode.postMessage({ 
            command: 'plotFromGrid', 
            data: {
                x: xAxisField,
                y: yAxisFields,
                xLabel: xAxisLabel,
                yLabels: yAxisLabels,
                filteredData: dataToPlot  // Null if using original fileData; otherwise grid-extracted data
            } 
        });
    }
    else {
        // For standalone, also extract from grid if computed columns are present
        const allColumnIds = [xAxisColumn, ...selectedColumns];
        const hasComputedColumns = allColumnIds.some(id => {
            const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === id);
            return colDef && colDef._valueGetterString;
        });
        
        let dataToPlot = null;
        if (hasComputedColumns && gridInstance) {
            // Extract data from grid (includes computed values)
            const columnsToExtract = [xAxisField, ...yAxisFields];
            const extractedData = [];
            
            gridInstance.forEachNodeAfterFilter((node) => {
                if (node.data) {
                    const rowData = {};
                    
                    // Get values (works for both data and computed columns)
                    rowData[xAxisField] = getColumnValue(xAxisColumn, node);
                    selectedColumns.forEach((colId, index) => {
                        rowData[yAxisFields[index]] = getColumnValue(colId, node);
                    });
                    
                    extractedData.push(rowData);
                }
            });
            
            dataToPlot = {
                headers: columnsToExtract,
                rowData: extractedData,
                columnTypes: {} // Type inference not needed for computed columns
            };
        }
        
        openPlotInNewTab(xAxisField, yAxisFields, xAxisLabel, yAxisLabels, dataToPlot);
    }
}

// Function to plot the selected columns
function plotSelectedColumns() {
    if (selectedColumns.size === 0 || !xAxisColumn) {
        console.error("No columns selected or X-Axis not set.");
        return;
    }

    plotColumns(xAxisColumn, Array.from(selectedColumns));
}

// Create a default options object from the given settings
function toPlotOptions(settings) {
    const opts = settings.opts || {};
    
    // Get labels from series if provided, otherwise use field names
    const xLabel = opts.series?.[0]?.label || settings.x;
    const yLabels = opts.series?.slice(1).map(s => s.label) || settings.y;
    
    const defaultTitle = (settings.x === ROW_NUM_NAME) ? yLabels.join(', ') : `${yLabels.join(', ')} vs ${xLabel}`;
    const title = opts.title || defaultTitle;
    
    return {
        title: title,
        id: 'chart',
        width: opts.width || 800,
        height: opts.height || 400,
        scales: opts.scales || {
            x: { time: false },
            y: { auto: true }
        },
        series: opts.series || [{ label: settings.x }].concat(settings.y.map((name, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: name,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1]
            };
        })),
        axes: opts.axes || [
            {
                stroke: '#fff',
                grid: { stroke: '#333' },
                ticks: { stroke: '#fff', font: '12px Arial' }
            },
            {
                stroke: '#fff',
                grid: { stroke: '#333' },
                ticks: { stroke: '#fff', font: '12px Arial' },
                label: yLabels.join(', ')
            }
        ],
        legend: opts.legend || {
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
    const value = Number(strOrNumber);
    return isNaN(value) ? null : value;
}

// Convert local file data into series data
function createPlotData(fileData, settings) {
    const data = [];
    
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
 * Infers column types during parsing for maximum efficiency (single pass).
 * @param content - The CSV content as a string
 * @param convertNumericColumns - Whether to convert numeric columns to numbers during parsing (default: true for grids)
 * @returns An object containing headers, rows, and inferred column types
 */
function parseCSVContent(content, convertNumericColumns = true) {
    const headers = [];
    const rows = [];
    const columnTypes = {};
    let currentRow = [];
    let currentValue = '';
    let insideQuotes = false;
    let rowCount = 0;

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
            // Handle automatic row number row
            if (currentRow.length === 0) {
                if (headers.length === 0) {
                    currentRow.push(ROW_NUM_NAME);
                } else {
                    currentRow.push(rows.length+1);
                }
            }
            currentRow.push(currentValue);
            currentValue = '';
        } else if (char === '\n' && !insideQuotes) {
            currentRow.push(currentValue);
            if (headers.length === 0) {
                headers.push(...currentRow);
                // Initialize all columns as potentially numeric
                headers.forEach(header => {
                    columnTypes[header] = 'number';
                });
            } else {
                // Infer column types from first data row only
                if (rowCount === 0) {
                    headers.forEach((header, index) => {
                        const value = currentRow[index];
                        
                        // Empty values default to text
                        if (value === null || value === undefined || value === '') {
                            columnTypes[header] = 'text';
                            return;
                        }
                        
                        // Check if value is numeric
                        const num = Number(value);
                        columnTypes[header] = isNaN(num) ? 'text' : 'number';
                    });
                }
                
                // Convert currentRow to an object with header keys
                const rowObject = Object.fromEntries(
                    headers.map((key, index) => {
                        const value = currentRow[index] ?? "";
                        
                        // Convert to number if flag is set and column type is numeric
                        if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                            const num = Number(value);
                            return [key, isNaN(num) ? value : num];
                        }
                        
                        return [key, value];
                    })
                );
                rows.push(rowObject);
                
                rowCount++;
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
        
        // Infer column types from first data row only
        if (rowCount === 0 && headers.length > 0) {
            headers.forEach((header, index) => {
                const value = currentRow[index];
                
                // Empty values default to text
                if (value === null || value === undefined || value === '') {
                    columnTypes[header] = 'text';
                    return;
                }
                
                // Check if value is numeric
                const num = Number(value);
                columnTypes[header] = isNaN(num) ? 'text' : 'number';
            });
        }
        
        const rowObject = Object.fromEntries(
            headers.map((key, index) => {
                const value = currentRow[index] ?? "";
                
                // Convert to number if flag is set and column type is numeric
                if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                    const num = Number(value);
                    return [key, isNaN(num) ? value : num];
                }
                
                return [key, value];
            })
        );
        rows.push(rowObject);
    }

    return { 
        headers: headers, 
        rowData: rows,
        columnTypes: columnTypes
    };
}

function deepMerge(target, source) {
    if (!source) {
        return target;
    }

    for (const key of Object.keys(source)) {
        const val = source[key];

        if (
            val &&
            typeof val === 'object' &&
            !Array.isArray(val)
        ) {
            target[key] = deepMerge(target[key] || {}, val);
        } else {
            target[key] = val;
        }
    }

    // Turn string rules into functions
    if (target.columnDefs?.cellClassRules) {
        target.columnDefs.cellClassRules = buildCellClassRules(target.columnDefs.cellClassRules);
    }
    return target;
}

function readAndParseCSV(filename) {
    if (selectedColumns) {
        selectedColumns.clear();
    }
    readFileContent(filename, content => {
        const fileData = parseCSVContent(content);
        createDefaultPlot(fileData);
        createGrid(fileData);
    });
}

function readTableSettings(filename) {
    readFileContent(filename, content => {
        const settings = JSON.parse(content);
        
        // Apply user options (includes styles)
        if (settings.userOptions) {
            applyUserOptions(settings.userOptions);
        }
        
        // Merge grid options with defaults
        const mergedGridOptions = settings.gridOptions 
            ? deepMerge({ ...DEFAULT_USER_GRID_OPTIONS }, settings.gridOptions)
            : DEFAULT_USER_GRID_OPTIONS;
        
        createGrid(gridData, mergedGridOptions);
    });
}

// Helper function to create a uPlot object
function createPlot(fileData, settings) {
    const opts = toPlotOptions(settings);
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
        data: data,
        fileData: fileData,
        opts: opts,
        title: opts.title
    };

    return chart;
}

// Helper function to create a uPlot object with the first column selected
function createDefaultPlot(fileData) {
    return createPlot(fileData, { x: fileData.headers[0], y: [fileData.headers[0]] });
}

// ============================================
//              PRIVATE FUNCTIONS
// ============================================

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
    
    return true;
}


function openPlotInNewTab(xAxisColumn, columns, xLabel, yLabels, dataToPlot = null) {

    // Use provided data (for computed columns), otherwise use current grid data
    const fileData = dataToPlot || gridData || (createPlot.currentChart ? createPlot.currentChart.fileData : null);
    if (!fileData) {
        console.error('No data available for plotting');
        return;
    }

    // Create the new chart with display names for labels
    const settings = { 
        x: xAxisColumn, 
        y: [...columns]
    };
    
    // Add label overrides if provided
    if (xLabel || yLabels) {
        settings.opts = settings.opts || {};
        const xDisplayLabel = xLabel || xAxisColumn;
        const yDisplayLabels = yLabels || columns;
        
        settings.opts.series = [
            { label: xDisplayLabel }
        ].concat(yDisplayLabels.map((label, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: label,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1]
            };
        }));
        
        // Also set axes labels
        settings.opts.axes = [
            {
                label: xDisplayLabel,
                stroke: '#fff',
                grid: { stroke: '#333' },
                ticks: { stroke: '#fff', font: '12px Arial' }
            },
            {
                label: yDisplayLabels.join(', '),
                stroke: '#fff',
                grid: { stroke: '#333' },
                ticks: { stroke: '#fff', font: '12px Arial' }
            }
        ];
    }
    
    createPlot(fileData, settings);

    const title = createPlot.currentChart.title;
    const data = JSON.stringify(createPlot.currentChart.data);
    const opts = JSON.stringify(createPlot.currentChart.opts);
    const newWindow = window.open();
    if (newWindow) {
        newWindow.document.write(`
            <!DOCTYPE html>
            <html>
            <head><title>${title}</title></head>
            <link rel="stylesheet" href="./lib/uPlot.min.css">
            <link rel="stylesheet" href="./darktheme.css">
            <script src="./lib/uPlot.iife.min.js"></script>
            <script src="./plot-standalone.js"></script>
            <body><div id="chart"></div></body>
            <script>
            const chart = new uPlot(${opts}, ${data}, document.getElementById('chart'));
            </script>
            </html>
        `);
        newWindow.document.close();
    }
}

function createSampleData(numPoints = 400) {
    const headers = ['X', 'Sin(x)', 'Cos(x)', 'Sin(x)+Cos(x)', 'Tan(x)', 'ATan(x)', 'X^2', 'X^3', 'EnumTest'];
    const rowData = [];

    for (let i = 0; i <= numPoints; i++) {
        const x = -8 * Math.PI + (16 * Math.PI * i / numPoints);
        const row = {
            'X': +x.toFixed(4),
            'Sin(x)': +Math.sin(x).toFixed(4),
            'Cos(x)': +Math.cos(x).toFixed(4),
            'Sin(x)+Cos(x)': +(Math.sin(x) + +Math.cos(x)).toFixed(4),
            'Tan(x)': +Math.tan(x).toFixed(4),
            'ATan(x)': +Math.atan(x).toFixed(4),
            'X^2': +(x * x).toFixed(4),
            'X^3': +(x * x * x).toFixed(4),
            'EnumTest': (Math.abs(x) < 0.5) ? 'NO_TEST' : ((x < 0) ? 'PASS' : 'FAIL')
        };
        rowData.push(row);
    }

    // Define column types for sample data
    const columnTypes = {
        'X': 'number',
        'Sin(x)': 'number',
        'Cos(x)': 'number',
        'Sin(x)+Cos(x)': 'number',
        'Tan(x)': 'number',
        'ATan(x)': 'number',
        'X^2': 'number',
        'X^3': 'number',
        'Enum': 'text'
    };

    return { headers, rowData, columnTypes };
}

function setupLocalDocument() {

    console.log("Running in a web environment (VSCode API not detected)");

    // Show the file browser
    showElement('browse');

    // Read the file from a file input
    document.getElementById('fileInput').addEventListener('change', function(event) {
        readAndParseCSV(event.target.files[0]);
    });

    sampleData = createSampleData();
    createDefaultPlot(sampleData);
    
    // Apply default user options in standalone mode
    applyUserOptions(DEFAULT_GRID_USER_OPTIONS);
    createGrid(sampleData);
    
    syncRegexModeUiFromToggle();

    // Prevent browser default behavior globally
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

    const dropArea = document.getElementById('csv-drop-area');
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

    const settingsDropArea = document.getElementById('table-drop-area');
    settingsDropArea.addEventListener('dragover', e => {
        e.preventDefault();
        settingsDropArea.classList.add('dragover');
    });

    settingsDropArea.addEventListener('dragleave', () => {
        settingsDropArea.classList.remove('dragover');
    });

    settingsDropArea.addEventListener('drop', e => {
        e.preventDefault();
        settingsDropArea.classList.remove('dragover');

        const file = e.dataTransfer.files[0];
        if (file && file.type === 'application/json') {
            readTableSettings(file);
        } else {
            alert('Please drop a JSON file.');
        }
    });
}

// =========================================
// Top level script execution
// =========================================

// Close custom menu if clicked outside
const contextMenu = document.getElementById('columnContextMenu');
if (contextMenu) {
    document.addEventListener('click', function () {
        contextMenu.style.display = 'none';
    });
}

// Handle grid context menu
const gridContextMenu = document.getElementById('grid-context-menu');
if (gridContextMenu) {
    // Hide on click outside
    document.addEventListener('click', function (e) {
        if (!gridContextMenu.contains(e.target)) {
            hideContextMenu();
        }
    });

    // Show on right-click on grid container
    const gridContainer = document.getElementById('grid-container');
    if (gridContainer) {
        gridContainer.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            
            // Try to detect if a column header was clicked
            let columnId = null;
            let target = e.target;
            
            // Walk up the DOM tree to find the header cell
            while (target && target !== gridContainer) {
                if (target.classList && target.classList.contains('ag-header-cell')) {
                    columnId = target.getAttribute('col-id');
                    break;
                }
                target = target.parentElement;
            }
            
            showContextMenu(e.clientX, e.clientY, columnId);
        });
    }
}

// Handle modal close on Escape key
document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
        const modal = document.getElementById('column-settings-modal');
        if (modal && modal.style.display === 'flex') {
            closeColumnSettingsEditor();
        }
    }
});

window.addEventListener('message', event => {
    const message = event.data; // The JSON data
    handleVSCodeMessage(message);
});

let vscode = null;
if (isVsCodeEnvironment()) {
    console.log("Running in VSCode extension");
    vscode = acquireVsCodeApi();
    vscode.postMessage({ command: 'initComplete' });
}
else {
    setupLocalDocument();
}