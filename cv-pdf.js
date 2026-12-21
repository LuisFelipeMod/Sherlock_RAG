import { buffer } from 'node:stream/consumers';
import MarkdownIt from 'markdown-it';
import { PDFDocument } from 'pdfkit';

const markdown = new MarkdownIt({ html: false });

function inlineText(token) {
  let result = '';
  let link;
  for (const child of token.children) {
    if (child.type === 'link_open') {
      link = { url: child.attrGet('href'), start: result.length };
    } else if (child.type === 'link_close' && link) {
      if (/^https?:\/\//u.test(link.url) && result.slice(link.start) !== link.url) result += ` (${link.url})`;
      link = undefined;
    } else {
      result += child.type === 'softbreak' || child.type === 'hardbreak' ? '\n' : child.content;
    }
  }
  return result.replace(/[‐‑–—]/gu, '-');
}

export async function renderResumePdf(title, content) {
  const pdf = new PDFDocument({ size: 'A4', margins: { top: 46, bottom: 46, left: 52, right: 52 }, info: { Title: title } });
  const output = buffer(pdf);
  const tokens = markdown.parse(content, {});
  const lists = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'bullet_list_open') lists.push({ marker: '• ' });
    else if (token.type === 'ordered_list_open') lists.push({ number: Number(token.attrGet('start') ?? 1) });
    else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') lists.pop();
    else if (token.type === 'list_item_open') {
      const list = lists.at(-1);
      list.pending = list.marker ?? `${list.number++}. `;
    } else if (token.type === 'heading_open') {
      const level = Number(token.tag.slice(1));
      if (i > 0) pdf.moveDown(0.5);
      const text = inlineText(tokens[i + 1]);
      const size = level === 1 ? 22 : level === 2 ? 14 : 11;
      pdf.font('Helvetica-Bold').fontSize(size).fillColor('#152539');
      if (pdf.y + pdf.heightOfString(text) + 26 > pdf.page.height - pdf.page.margins.bottom) pdf.addPage();
      pdf.text(text, { paragraphGap: 5 });
      i += 2;
    } else if (token.type === 'inline') {
      const list = lists.at(-1);
      const marker = list?.pending ?? '';
      if (list) list.pending = '';
      pdf.font('Helvetica').fontSize(10.5).fillColor('#202831')
        .text(marker + inlineText(token), { indent: 0, lineGap: 2, paragraphGap: marker ? 3 : 6 });
    } else if (token.type === 'fence' || token.type === 'code_block') {
      pdf.font('Helvetica').fontSize(10.5).fillColor('#202831')
        .text(token.content.trimEnd(), { lineGap: 2, paragraphGap: 6 });
    }
  }
  pdf.end();
  return output;
}
