# VSPlotter

VSPlotter is a lightweight, high-performance plotting extension for Visual Studio Code. It allows you to quickly create and visualize plots from CSV files directly within your VS Code environment.

## Features

- Create plots from CSV files within VS Code
- Lightweight and high-performance plotting using the uPlot API
- Interactive selection of x-axis and y-axis columns
- Support for multiple y-axis columns against a single x-axis
- Automatic handling of non-numeric data with optional enum label generation
- Seamless integration with VS Code's interface

## Quick Start

1. Open a CSV file in VS Code
2. Run the command `VSPlotter: Create Plot from Active CSV File`
3. Select your x-axis and y-axis columns
4. View your plot in a new VS Code tab

## Commands

- `VSPlotter: Show Sample Chart`: Displays a sample chart to demonstrate the extension's capabilities
- `VSPlotter: Create Plot from Active CSV File`: Creates a plot from the currently active CSV file

## Performance

VSPlotter is built on top of the [uPlot](https://github.com/leeoniya/uPlot) charting library, known for its exceptional performance and small footprint. This ensures that VSPlotter can handle large datasets with ease, providing a smooth and responsive plotting experience even for complex visualizations.

## Requirements

- Visual Studio Code v1.60.0 or higher

## Known Issues

- Quoted strings or line breaks inside CSV not supported

## Release Notes

See the [CHANGELOG](CHANGELOG.md) for details on each release.

## Acknowledgements

VSPlotter is powered by [uPlot](https://github.com/leeoniya/uPlot), a fast, tiny chart for time series, lines, areas, ohlc & bars.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE.md) file for details.

---

**Enjoy plotting with VSPlotter!**
