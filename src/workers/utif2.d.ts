declare module 'utif2' {
  export type Page = {
    [tag: `t${number}`]: number[];
    data: Uint8Array;
    width: number;
    height: number;
  };
  export function decode(data: ArrayBuffer): Page[];
  export function decodeImage(data: ArrayBuffer, page: Page, pages: Page[]): void;
  export function toRGBA8(page: Page): Uint8Array;
}
