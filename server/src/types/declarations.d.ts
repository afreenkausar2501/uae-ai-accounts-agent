declare module 'pdf-parse' {
  const pdfParse: (dataBuffer: Buffer | Uint8Array) => Promise<{
    numpages: number;
    text: string;
    info: Record<string, unknown>;
  }>;
  export default pdfParse;
}
