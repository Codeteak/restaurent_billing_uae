// Minimal typing for the pdfkit build used by the closing-report PDF (lib/reports/pdf.ts).
declare module "@react-pdf/pdfkit" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const PDFDocument: any;
  export default PDFDocument;
}
