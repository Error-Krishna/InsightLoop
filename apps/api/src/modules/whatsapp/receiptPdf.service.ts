import PDFDocument from 'pdfkit';
import type { CompanyPdfContext } from '../bills/pdf.service.js';
import type { BillDoc } from '../bills/bills.repository.js';

export class WhatsAppReceiptPdfService {
  static async renderPaymentReceiptPdf(params: {
    company?: CompanyPdfContext | null;
    bill: BillDoc;
    paymentAmount: number;
    paymentDate: string;
    paymentNotes?: string;
    totalPaid: number;
    balanceDue: number;
    receiptNumber: string;
  }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 48 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => {
        resolve(Buffer.concat(chunks));
      });
      doc.on('error', reject);

      const companyName = params.company?.name || 'InsightLoop Business';
      doc.fontSize(18).font('Helvetica-Bold').text(companyName, { align: 'left' });
      if (params.company?.address) {
        doc.fontSize(9).font('Helvetica').fillColor('#475569').text(params.company.address);
      }
      if (params.company?.phone || params.company?.email) {
        doc
          .fontSize(9)
          .fillColor('#475569')
          .text([params.company.phone, params.company.email].filter(Boolean).join(' | '));
      }

      doc.moveDown(1.2);
      doc
        .fontSize(15)
        .font('Helvetica-Bold')
        .fillColor('#0F172A')
        .text('PAYMENT RECEIPT', { align: 'right' });
      doc
        .fontSize(10)
        .font('Helvetica')
        .fillColor('#334155')
        .text(`Receipt No: ${params.receiptNumber}`, { align: 'right' })
        .text(`Date: ${params.paymentDate.slice(0, 10)}`, { align: 'right' });

      doc.moveDown(1);
      doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#CBD5E1').stroke();
      doc.moveDown(1);

      doc.fontSize(10).font('Helvetica-Bold').fillColor('#0F172A').text('Received From:');
      doc.fontSize(11).font('Helvetica').text(params.bill.buyer?.name || 'Valued Customer');
      if (params.bill.buyer?.phone) {
        doc.fontSize(9).fillColor('#475569').text(`Phone: ${params.bill.buyer.phone}`);
      }
      if (params.bill.buyer?.address) {
        doc.fontSize(9).fillColor('#475569').text(params.bill.buyer.address);
      }

      doc.moveDown(1.2);
      const startY = doc.y;
      doc.rect(48, startY, 499, 110).fillAndStroke('#F8FAFC', '#E2E8F0');
      doc.fillColor('#0F172A').fontSize(10).font('Helvetica-Bold');
      doc.text('Invoice Reference:', 64, startY + 16);
      doc.font('Helvetica').text(params.bill.invoice_number || params.bill._id.toString(), 220, startY + 16);

      doc.font('Helvetica-Bold').text('Amount Received Now:', 64, startY + 38);
      doc.font('Helvetica-Bold').fillColor('#047857').text(`INR ${params.paymentAmount.toFixed(2)}`, 220, startY + 38);

      doc.fillColor('#0F172A').font('Helvetica-Bold').text('Total Paid on Invoice:', 64, startY + 60);
      doc.font('Helvetica').text(`INR ${params.totalPaid.toFixed(2)}`, 220, startY + 60);

      doc.font('Helvetica-Bold').text('Remaining Balance Due:', 64, startY + 82);
      doc.font('Helvetica').text(`INR ${params.balanceDue.toFixed(2)}`, 220, startY + 82);

      doc.y = startY + 128;
      if (params.paymentNotes) {
        doc.fontSize(9).fillColor('#475569').text(`Notes: ${params.paymentNotes}`);
      }

      doc.moveDown(2);
      doc
        .fontSize(9)
        .fillColor('#64748B')
        .text(`Thank you for your business with ${companyName}.`, { align: 'center' });

      doc.end();
    });
  }
}
