import {
  generatePublicId,
  PUBLIC_ID_ALPHABET,
  PUBLIC_ID_LENGTH,
} from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 characters', () => {
    expect(generatePublicId()).toHaveLength(PUBLIC_ID_LENGTH);
    expect(PUBLIC_ID_LENGTH).toBe(11);
  });

  it('should use only the 64-symbol URL-safe alphabet', () => {
    expect(PUBLIC_ID_ALPHABET).toHaveLength(64);
    expect(new Set(PUBLIC_ID_ALPHABET).size).toBe(64);

    for (let i = 0; i < 1000; i++) {
      expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should not produce a duplicate in 10000 consecutive calls', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10000; i++) {
      seen.add(generatePublicId());
    }
    expect(seen.size).toBe(10000);
  });

  it('should reach every symbol of the alphabet at every position', () => {
    const perPosition = Array.from(
      { length: PUBLIC_ID_LENGTH },
      () => new Set<string>(),
    );
    for (let i = 0; i < 20000; i++) {
      const id = generatePublicId();
      for (let p = 0; p < PUBLIC_ID_LENGTH; p++) {
        perPosition[p].add(id[p]);
      }
    }
    for (const symbols of perPosition) {
      expect(symbols.size).toBe(64);
    }
  });
});
