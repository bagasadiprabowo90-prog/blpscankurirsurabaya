import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Search, X, ArrowRight, Trash2, RotateCcw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ResiRecord } from '@/lib/db';
import { getCategoryConfig, COURIER_CATEGORIES, CourierCategory } from '@/lib/courierCategories';

interface SearchResiProps {
  records: ResiRecord[];
  searchTerms: string[];
  onSearchTermsChange: (terms: string[]) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  searchScope: 'current' | 'all';
  onScopeChange: (scope: 'current' | 'all') => void;
  activeCategory: CourierCategory;
  onJumpToCategory?: (category: CourierCategory) => void;
  onDeleteSingle?: (id: string) => void;
  onDeleteMultiple?: (ids: string[]) => void;
}

export function SearchResi({
  records,
  searchTerms,
  onSearchTermsChange,
  searchQuery,
  onSearchChange,
  searchScope,
  onScopeChange,
  activeCategory,
  onJumpToCategory,
  onDeleteSingle,
  onDeleteMultiple,
}: SearchResiProps) {
  // Local input state for live typing / barcode scanning before Enter turns it into a chip
  const [localInput, setLocalInput] = useState(searchQuery);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync with external searchQuery changes (e.g. Reset Pencarian)
  useEffect(() => {
    setLocalInput(searchQuery);
  }, [searchQuery]);

  // Add one or more terms as separate chips (deduplicated, uppercase)
  const addTerms = useCallback(
    (newRawTerms: string[]) => {
      const cleaned = newRawTerms
        .map((t) => t.trim().toUpperCase())
        .filter((t) => t.length > 0);
      if (cleaned.length === 0) return;

      const existing = new Set(searchTerms);
      const next = [...searchTerms];
      for (const term of cleaned) {
        if (!existing.has(term)) {
          existing.add(term);
          next.push(term);
        }
      }
      onSearchTermsChange(next);
    },
    [searchTerms, onSearchTermsChange]
  );

  // Commit current input text into a chip and clear the input box for the next scan
  const commitCurrentInput = useCallback(() => {
    const trimmed = localInput.trim().toUpperCase();
    if (!trimmed) return;
    addTerms([trimmed]);
    setLocalInput('');
    onSearchChange('');
  }, [localInput, addTerms, onSearchChange]);

  const removeTerm = useCallback(
    (termToRemove: string) => {
      onSearchTermsChange(searchTerms.filter((t) => t !== termToRemove));
      inputRef.current?.focus();
    },
    [searchTerms, onSearchTermsChange]
  );

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase();

    // Jika ada pemisah (koma, titik koma, newline, atau spasi), pecah jadi chip terpisah
    if (/[\n\r,;\s]/.test(raw)) {
      const parts = raw.split(/[\n\r,;\s]+/);
      const hasTrailingSeparator = /[\n\r,;\s]$/.test(raw);
      const toCommit = hasTrailingSeparator ? parts : parts.slice(0, -1);
      const remainder = hasTrailingSeparator ? '' : (parts[parts.length - 1] || '');

      addTerms(toCommit);
      setLocalInput(remainder);
      onSearchChange(remainder.trim());
      return;
    }

    setLocalInput(raw);
    onSearchChange(raw.trim());
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (/[\n\r,;\s]/.test(pasted)) {
      e.preventDefault();
      const tokens = pasted.split(/[\n\r,;\s]+/).filter(Boolean);
      addTerms(tokens);
      setLocalInput('');
      onSearchChange('');
    }
  };

  const handleSearchButtonClick = () => {
    commitCurrentInput();
    inputRef.current?.focus();
  };

  const handleClear = () => {
    setLocalInput('');
    onSearchChange('');
    onSearchTermsChange([]);
    inputRef.current?.focus();
  };

  // Keyboard navigation & shortcut
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault();
      commitCurrentInput();
    } else if (e.key === 'Backspace' && localInput === '' && searchTerms.length > 0) {
      // Seperti Gmail: Backspace saat input kosong menghapus kotak resi terakhir
      e.preventDefault();
      onSearchTermsChange(searchTerms.slice(0, -1));
    } else if (e.key === 'Escape') {
      if (localInput) {
        setLocalInput('');
        onSearchChange('');
      } else {
        handleClear();
      }
    }
    // Prevent global barcode scanner capture from intercepting typing/scanning in search box
    e.stopPropagation();
  };

  // Global Ctrl+F / Ctrl+K shortcut to focus search
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'k')) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Gabungkan semua chip + input aktif yang sedang diketik
  const activeInput = searchQuery.trim().toUpperCase();
  const allQueries = useMemo(() => {
    const set = new Set<string>(searchTerms);
    if (activeInput) set.add(activeInput);
    return Array.from(set);
  }, [searchTerms, activeInput]);

  const hasAnyQuery = allQueries.length > 0;

  // Filtered matches calculation (cocok dengan SALAH SATU resi di daftar pencarian)
  const matchedRecords = useMemo(() => {
    if (!hasAnyQuery) return [];
    return records.filter((r) => {
      const upper = r.resi.toUpperCase();
      const match = allQueries.some((q) => upper.includes(q));
      if (searchScope === 'current') {
        return match && r.category === activeCategory;
      }
      return match;
    });
  }, [records, allQueries, hasAnyQuery, searchScope, activeCategory]);

  // Matches across all categories for summary / jump
  const crossCategoryMatches = useMemo(() => {
    if (!hasAnyQuery) return [];
    const results: { category: CourierCategory; count: number; firstRecord: ResiRecord }[] = [];
    for (const cat of COURIER_CATEGORIES) {
      const catRecords = records.filter((r) => r.category === cat.id);
      const matches = catRecords.filter((r) => {
        const upper = r.resi.toUpperCase();
        return allQueries.some((q) => upper.includes(q));
      });
      if (matches.length > 0) {
        results.push({ category: cat.id, count: matches.length, firstRecord: matches[0] });
      }
    }
    return results;
  }, [records, allQueries, hasAnyQuery]);

  const totalMatchesAcrossAll = crossCategoryMatches.reduce((acc, curr) => acc + curr.count, 0);
  const activeConfig = getCategoryConfig(activeCategory);

  // Single exact match found (great for quick delete)
  const singleMatch = matchedRecords.length === 1 ? matchedRecords[0] : null;

  return (
    <div className="bg-card border rounded-lg p-2.5 sm:p-3 shadow-xs space-y-2">
      {/* Search Bar Input (Multi-Chip ala Gmail) & Action Buttons */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div
          onClick={() => inputRef.current?.focus()}
          className={cn(
            'relative flex-1 flex flex-wrap items-center gap-1.5 min-h-9 pl-8 pr-8 py-1 rounded-md border border-input bg-background cursor-text',
            'focus-within:ring-1 focus-within:ring-ring focus-within:border-ring transition-shadow'
          )}
        >
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground pointer-events-none" />

          {/* Chip / Box untuk setiap resi yang sudah discan/diinput */}
          {searchTerms.map((term) => (
            <span
              key={term}
              className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-primary/12 border border-primary/30 text-foreground font-mono text-xs font-semibold tracking-wide animate-in fade-in zoom-in-95 duration-150"
            >
              <span>{term}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeTerm(term);
                }}
                className="p-0.5 rounded-sm text-muted-foreground hover:text-destructive hover:bg-destructive/15 transition-colors"
                title={`Hapus ${term} dari pencarian`}
                aria-label={`Hapus ${term}`}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}

          <input
            ref={inputRef}
            type="text"
            value={localInput}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              searchTerms.length === 0
                ? 'Scan atau ketik beberapa resi... (Ctrl+F)'
                : 'Scan resi lain...'
            }
            className="flex-1 min-w-[140px] h-6 bg-transparent font-mono text-sm uppercase tracking-wider text-foreground placeholder:text-muted-foreground placeholder:normal-case placeholder:tracking-normal focus:outline-none"
            autoComplete="off"
            spellCheck={false}
          />

          {(localInput || searchTerms.length > 0) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleClear();
              }}
              className="absolute right-2 top-2 p-1 rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              title="Bersihkan semua pencarian (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Action Buttons: Tombol Cari & Scope */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Tombol CARI Utama */}
          <Button
            type="button"
            onClick={handleSearchButtonClick}
            size="sm"
            className="h-9 px-3.5 gap-1.5 font-medium shadow-xs"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Cari</span>
          </Button>

          {/* Scope Toggle: Tab Ini vs Semua Tab (dengan sliding highlight pill & motion effect) */}
          <div
            role="group"
            aria-label="Cakupan pencarian"
            className="relative grid grid-cols-2 items-center h-9 rounded-lg border border-border/80 p-1 bg-muted/70 text-xs shrink-0 select-none overflow-hidden shadow-inner"
          >
            {/* Sliding Active Pill Indicator */}
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md shadow-sm',
                'transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
                searchScope === 'all' ? 'translate-x-full bg-primary' : 'translate-x-0'
              )}
              style={
                searchScope === 'current'
                  ? { backgroundColor: activeConfig.color }
                  : undefined
              }
            />

            <button
              type="button"
              onClick={() => onScopeChange('current')}
              aria-pressed={searchScope === 'current'}
              className={cn(
                'relative z-10 flex items-center justify-center gap-1.5 px-3 h-full rounded-md text-xs font-semibold tracking-wide transition-all duration-300',
                searchScope === 'current'
                  ? 'text-white drop-shadow-xs scale-[1.02]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              title={`Hanya cari di tab ${activeConfig.name}`}
            >
              <span
                className={cn(
                  'w-1.5 h-1.5 rounded-full transition-all duration-300',
                  searchScope === 'current' ? 'bg-white scale-110' : 'opacity-70'
                )}
                style={
                  searchScope !== 'current'
                    ? { backgroundColor: activeConfig.color }
                    : undefined
                }
              />
              <span>Tab {activeConfig.shortName}</span>
            </button>

            <button
              type="button"
              onClick={() => onScopeChange('all')}
              aria-pressed={searchScope === 'all'}
              className={cn(
                'relative z-10 flex items-center justify-center gap-1.5 px-3 h-full rounded-md text-xs font-semibold tracking-wide transition-all duration-300',
                searchScope === 'all'
                  ? 'text-primary-foreground drop-shadow-xs scale-[1.02]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              title="Cari di semua kategori kurir"
            >
              <span>Semua Tab</span>
            </button>
          </div>

          {hasAnyQuery && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClear}
              className="h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
              title="Reset pencarian"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Search Feedback & Results Banner */}
      {hasAnyQuery && (
        <div className="pt-1 border-t text-xs flex flex-wrap items-center justify-between gap-2">
          {/* Status info */}
          <div className="flex items-center gap-2 flex-wrap">
            {matchedRecords.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                Ditemukan <strong className="font-mono text-primary font-bold">{matchedRecords.length}</strong> resi
                {allQueries.length > 1 && (
                  <span className="text-muted-foreground">({allQueries.length} kata kunci)</span>
                )}
                {searchScope === 'current' ? ` di tab ${activeConfig.shortName}` : ' di semua tab'}:
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-destructive font-medium">
                <AlertCircle className="w-3.5 h-3.5" />
                Tidak ditemukan resi yang cocok
                {allQueries.length === 1 ? ` dengan "${allQueries[0]}"` : ` dari ${allQueries.length} resi`} di tab{' '}
                {activeConfig.shortName}.
              </span>
            )}

            {/* If 0 in current tab but found in other tabs */}
            {searchScope === 'current' && matchedRecords.length === 0 && totalMatchesAcrossAll > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onScopeChange('all')}
                className="h-6 px-2 text-[11px] gap-1 text-primary border-primary/40 hover:bg-primary/10"
              >
                Cari di Semua Tab ({totalMatchesAcrossAll} ditemukan)
                <ArrowRight className="w-3 h-3" />
              </Button>
            )}

            {/* Jump to specific tab badges if matches across categories */}
            {searchScope === 'all' && crossCategoryMatches.length > 1 && (
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-muted-foreground text-[11px]">Kategori:</span>
                {crossCategoryMatches.map(({ category, count }) => {
                  const config = getCategoryConfig(category);
                  const isCurrent = category === activeCategory;
                  return (
                    <button
                      key={category}
                      type="button"
                      onClick={() => onJumpToCategory?.(category)}
                      className={cn(
                        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors border',
                        isCurrent
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-muted/60 hover:bg-muted text-foreground border-border'
                      )}
                    >
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: config.color }} />
                      {config.shortName} ({count})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick Delete Button(s) */}
          {singleMatch && onDeleteSingle && (
            <div className="flex items-center gap-2 ml-auto">
              <span className="text-muted-foreground text-[11px] hidden sm:inline">
                Mau hapus resi ini?
              </span>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => onDeleteSingle(singleMatch.id)}
                className="h-7 px-2.5 text-xs font-semibold gap-1.5 shadow-xs"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Resi Ini
              </Button>
            </div>
          )}

          {matchedRecords.length > 1 && onDeleteMultiple && (
            <div className="flex items-center gap-2 ml-auto">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => onDeleteMultiple(matchedRecords.map((r) => r.id))}
                className="h-7 px-2.5 text-xs font-semibold gap-1.5 shadow-xs"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Semua Hasil ({matchedRecords.length})
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Utility: Highlight substring match dalam nomor resi (mendukung 1 atau banyak kata kunci).
 */
export function HighlightedResi({
  resi,
  query = '',
  queries,
}: {
  resi: string;
  query?: string;
  queries?: string[];
}) {
  const activeQueries = (queries && queries.length > 0 ? queries : [query])
    .map((q) => q.trim().toUpperCase())
    .filter(Boolean);

  if (activeQueries.length === 0) return <>{resi}</>;

  const upperResi = resi.toUpperCase();
  const matchedQuery = activeQueries.find((q) => upperResi.includes(q));
  if (!matchedQuery) return <>{resi}</>;

  const index = upperResi.indexOf(matchedQuery);
  const before = resi.slice(0, index);
  const match = resi.slice(index, index + matchedQuery.length);
  const after = resi.slice(index + matchedQuery.length);

  return (
    <>
      {before}
      <mark className="bg-amber-300 dark:bg-amber-500/40 text-foreground rounded-xs px-0.5 font-bold">
        {match}
      </mark>
      {after}
    </>
  );
}
