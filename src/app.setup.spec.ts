import { trustProxySetting } from './app.setup';

describe('trustProxySetting', () => {
  it('trusts only a proxy on the same machine by default', () => {
    expect(trustProxySetting(undefined)).toBe('loopback');
    expect(trustProxySetting('  ')).toBe('loopback');
  });

  it('accepts booleans, hop counts, and address lists', () => {
    expect(trustProxySetting('false')).toBe(false);
    expect(trustProxySetting('true')).toBe(true);
    expect(trustProxySetting('1')).toBe(1);
    expect(trustProxySetting('loopback, 10.0.0.4')).toBe('loopback, 10.0.0.4');
  });
});
