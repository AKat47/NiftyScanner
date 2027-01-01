import { describe, it, expect } from 'vitest';
import { loadIndexFunctions } from '../helpers/indexFunctions.mjs';

const { escHtml, jsq, jsn } = loadIndexFunctions(['escHtml', 'jsq', 'jsn'], { String, isFinite });

// Decode the entities escHtml produces, as an HTML parser does for attribute values.
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

describe('index.html escaping helpers', () => {
  it('escHtml escapes every HTML-significant character', () => {
    expect(escHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  });

  it('escHtml leaves ordinary tickers readable and tolerates null / numbers', () => {
    expect(escHtml('M&M')).toBe('M&amp;M');
    expect(escHtml('BAJAJ-AUTO')).toBe('BAJAJ-AUTO');
    expect(escHtml(null)).toBe('');
    expect(escHtml(undefined)).toBe('');
    expect(escHtml(0)).toBe('0');
  });

  it('jsq keeps a value inside a single-quoted JS string in an inline handler', () => {
    const evil = `x');alert(1);//`;
    expect(jsq(evil)).not.toMatch(/['"<>]/); // nothing can close the attribute or the string
    const attr = `fn('${jsq(evil)}')`;
    // After the browser decodes the attribute, the JS source is a single string literal.
    const js = decode(attr);
    let got;
    new Function('fn', js)((v) => { got = v; });
    expect(got).toBe(evil);
  });

  it('jsq escapes backslashes and newlines', () => {
    let got;
    new Function('fn', decode(`fn('${jsq('a\\b\nc')}')`))((v) => { got = v; });
    expect(got).toBe('a\\b c');
  });

  it('jsn only lets finite numbers through', () => {
    const id = 1735689600000 + 0.1234; // ids are Date.now() + Math.random()
    expect(Number(jsn(id))).toBe(id);
    expect(jsn('12.5')).toBe('12.5');
    expect(jsn('1);alert(1')).toBe('0');
    expect(jsn(undefined)).toBe('0');
    expect(jsn(Infinity)).toBe('0');
  });
});
