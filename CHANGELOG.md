# Change Log

All notable changes to the "vsplotter" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.4.0] - 2025-11-04

### Added
- New setting `openInSubPlots` to display multiple Y-axes as separate stacked subplots with synced cursors and X-axis zoom (defaults to shared y-axis)
- Explicit width and height options in the plot settings editor for easy dimension control
- File info label to chart webview to display file path

### Changed
- Charts automatically resize when the webview panel is resized using ResizeObserver for proper VSCode webview support
- Non-enumerated Y-axes are now consolidated into a single axis with comma-separated labels for cleaner visualization
- Axis configuration logic moved from HTML to TypeScript for better testability and maintainability
- Plot title and axis labels now scale responsively with the panel size for optimal readability
- File parsing now happens in parallel with plot selection dialog for improved performance

## [1.3.0] - 2025-10-27

### Added
- Support for opening multiple plots at once for a single file
- New setting `retainPlotContextWhenHidden` to control whether plot webviews retain context when hidden (defaults to true)
- New setting `retainGridContextWhenHidden` to control whether grid webviews retain context when hidden (defaults to true)
- New setting `defaultOpenAllPlotsMax` to configure the maximum number of plots to automatically open without prompting (defaults to 4)
- Edit plot settings command: Right-click any saved plot to modify its X/Y axis configuration, title, or uPlot options
- Duplicate plot settings command: Easily create variations of existing plot settings with automatic naming

### Changed
- When opening saved plots, if there are more than `defaultOpenAllPlotsMax` plots, a multi-select dialog will appear to choose which plots to open
- Updated plot panel creation to use configurable context retention settings

## [1.2.0] - 2025-10-21

### Added
- File Explorer Include and Exclude patterns to settings UI
- Enhanced file filtering capabilities for better workspace organization
- Restored Saved Plots view under File Explorer in Tree View

### Fixed
- Automatic row number computation fixed

## [1.1.0] - 2025-10-21

### Added
- Auto-Plot Configuration Support
  - Save and load auto-plot configurations to/from JSON files
  - Automatic plot generation based on file patterns and saved settings
  - Support for `.vscode/vsplotter.json` configuration files in workspace
- File Explorer Integration
  - Added File Explorer to VSPlotter Plots tree view
  - Automatic file discovery and organization
  - Support for auto-refresh when files change (configurable)
- Enhanced Settings Management
  - New "Open Settings" command for quick access to VSPlotter configuration
  - Improved settings organization and accessibility
- Incremental CSV Parsing
  - Better performance for large CSV files
  - Improved memory usage and parsing speed
- Enhanced User Experience
  - Better contrast for uPlot drag selection
  - Improved chart webview organization
  - Disabled pagination by default for better performance

### Changed
- Moved chart webview to dedicated `chart.html` file for better organization
- Cleaned up grid HTML and plot logic for improved maintainability
- Updated default grid options for better performance

### Fixed
- Fixed unnecessary parsing in `vsplotter.createNewChart` command
- Better error handling and user feedback

## [1.0.0] - 2025-07-05

### Added
- Added usage examples and walkthrough
- Added automatic row num column

### Changed
- Updated default user grid options

### Fixed
- Fixed width of sidebar

## [0.6.1] - 2025-04-18

### Added
- Significantly improved grid performance and configuration options.

## [0.6.0] - 2025-04-09

### Added
- Support for creating AG Grid Tables from CSV files.
- New commands to generate grid table directly from the extension.

### Changed
- Updated commands to include AG Grid functionality.
- Added "delete all" functionality in VS Plotter Tree View

## [0.5.2] - 2024-10-03

### Fixed
- Fixed bug where '0' was being replaced with null when coverting strings to numbers

### Changed
- Allow selection of the same column for X and Y
- Removed .json extension from default file extensions (can still be added manually in settings)
- Updated 'plot.html' file to use equivalent parsing logic to extension

## [0.5.1] - 2024-09-20

### Fixed
- Fixed typo in README 
- Added missing file extension settings

## [0.5.0] - 2024-09-20

### Added
- Enhanced TreeView user interface for plot customization
- Configuration settings for default plot parameters

## [0.4.1] - 2024-09-06

### Fixed
- Fixed bug where files larger than ~50MB would not render correctly

## [0.4.0] - 2024-09-06

### Added
- Added support for JSON files
- Improved CSV parsing capabilities
  - Support for line breaks, quoted strings, and empty cells
- Continuous Integration (CI) pipeline
  - Automated unit testing using npm test

## [0.3.1] - 2024-09-04

### Added
- Added application Icon and repository URL for VSCode Extension Package Release

## [0.3.0] - 2024-09-03

### Added
- Tree view to display and manage plots
  - File nodes show all plots for a given CSV file
  - Plot nodes show individual plots within each file
- Context menu actions for tree view items
  - "Create Chart" action for file nodes
  - "Delete" action for both file and plot nodes
- Icons for tree view items
  - File icon for CSV files
  - Graph icon for individual plots
  - Trash can icon for delete action
- Click callback functionality on tree view items to open plots
- Improved error handling and user feedback

### Changed
- Refactored `createChart` command to handle both file explorer and tree view contexts
- Updated UI to integrate new tree view functionality

### Fixed
- Various bug fixes and performance improvements

## [0.2.0] - 2024-08-30

### Added
- Support for plotting multiple Y-axes against a single X-axis
- Custom plot creation dialog for selecting X and Y columns
- Enum support for non-numeric data columns
- Dark theme support for plots

### Changed
- Improved plot rendering and styling
- Enhanced CSV parsing capabilities

## [0.1.0] - 2024-08-29

### Added
- Initial release
- Basic CSV file parsing
- Simple line plot creation from CSV data
- Sample chart display functionality