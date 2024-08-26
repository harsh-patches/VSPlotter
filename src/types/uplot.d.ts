// uplot.d.ts
declare module 'uplot' {
  export interface Options {
    title?: string;
    width?: number;
    height?: number;
  }

  export default class uPlot {
    constructor(options: Options, data: (number[] | string[])[], container: HTMLElement | null);
  }
}