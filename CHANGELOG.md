# Change Log

All notable changes to the "vsplotter" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.1.0] - 2024-08-29

### Added
- Initial release of VSPlotter extension 
- Ability to create plots from CSV files within VS Code using uPlot
- Command to create a plot from the active CSV file: `VSPlotter: Create Plot from Active CSV File`
- User interface for selecting x-axis and y-axis columns using VS Code's QuickPick
- Support for plotting multiple y-axis columns against a single x-axis column
- Automatic handling of non-numeric data with optional enum label generation
- Error handling and informative messages for various scenarios (e.g., no active file, non-CSV file)

### Technical
- Implemented core plotting functionality in `vsplotter.ts`
- Set up basic extension structure and configuration in `package.json`
- Configured development environment with TypeScript, ESLint, and VS Code testing tools