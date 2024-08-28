// uplot.d.ts
declare module 'uplot' {

  // Local data storage format
  export type PlotFileData = {
      [key: string] : (string | number)[];
  };

  // Expected uPlot Format
  export type PlotPoint = number | null;
  export type PlotSeriesData = PlotPoint[];
  export type PlotData = PlotSeriesData[];

  export type PlotOptions = {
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

  export type PlotSettings = {
      x: string;
      y: string[];
      opts?: PlotOptions;
  };

  export type PlotInfo = {
      id : string,
      data : PlotData;
      opts : PlotOptions;
  };

  export type SeriesColor = [ string, string ]; // Line color name, Fill rgba

  // Function declarations
  export function isVsCodeEnvironment() : boolean;
}