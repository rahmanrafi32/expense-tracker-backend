import { escapeHtml } from './html';

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    expect(escapeHtml(`<a href="https://evil.example">Click</a> & 'win'`)).toBe(
      '&lt;a href=&quot;https://evil.example&quot;&gt;Click&lt;/a&gt; &amp; &#39;win&#39;',
    );
  });

  it('leaves plain text unchanged', () => {
    expect(escapeHtml('Netflix — 1,200.00')).toBe('Netflix — 1,200.00');
  });
});
