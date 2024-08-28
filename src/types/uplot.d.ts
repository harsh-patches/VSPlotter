// uplot.d.ts
declare module 'uplot' {

  // Local data storage format
  type PlotFileData = {
      [key: string] : (string | number)[];
  };

  // Expected uPlot Format
  type PlotPoint = number | null;
  type PlotSeriesData = PlotPoint[];
  type PlotData = PlotSeriesData[];

  type PlotOptions = {
      title: string,
      id: string,
      width: number,
      height: number,
      scales: {
          x: { time: boolean },
          y: { auto: boolean }
      },
      series: {
              label: string,
              stroke?: string, /* Line color */
              fill?: string /* Area fill color */
      }[],
      axes: {
              stroke: string, /* Axis line color */
              grid: { stroke: string }, /* Grid color */
              ticks: { stroke: string, font: string } /* Tick marks and labels color */
      }[],
      legend?: {
          show: boolean,
          position: string, // top, bottom, left, right
          labels: { color: string }
      },
  };

  type PlotSettings = {
      x: string;
      y: string[];
      opts?: PlotOptions;
  };

  type PlotInfo = {
      id : string,
      data : PlotData;
      opts : PlotOptions;
  };

  type SeriesColor = [ string, string ]; // Line color name, Fill rgba
}