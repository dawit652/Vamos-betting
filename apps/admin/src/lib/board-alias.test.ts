import { describe, expect, it } from 'vitest';
import { boardAlias } from './board-alias';

describe('boardAlias', () => {
  it('replaces the names in any case', () => {
    expect(boardAlias('Hulusport board and NAROBET events, hulusport again')).toBe(
      'mr-x board and mr-z events, mr-x again',
    );
    expect(boardAlias('pissbett board, Pissbett1 prices')).toBe('mr-p board, mr-p prices');
    expect(boardAlias('Meribets board, meribets prices')).toBe('mr-r board, mr-r prices');
  });

  it('leaves other text alone', () => {
    expect(boardAlias('Arsenal v Chelsea')).toBe('Arsenal v Chelsea');
    expect(boardAlias('')).toBe('');
  });
});
