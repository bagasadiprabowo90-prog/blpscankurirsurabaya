import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ScanInput } from '@/components/ScanInput';
import { CategoryTabs } from '@/components/CategoryTabs';
import { ResiTable } from '@/components/ResiTable';
import { StatsCard } from '@/components/StatsCard';
import { ActionButtons } from '@/components/ActionButtons';
import { SearchResi } from '@/components/SearchResi';
import {
  WatchlistPanel,
  WatchlistItem,
  loadWatchlist,
  saveWatchlist,
  loadWatchlistActive,
  saveWatchlistActive,
  loadWatchlistSaveToList,
  saveWatchlistSaveToList,
  checkWatchlist,
} from '@/components/WatchlistPanel';
import { WatchlistAlert } from '@/components/WatchlistAlert';
import { 
  addResi, 
  addBulkResi, 
  getAllResi, 
  deleteResi, 
  deleteMultipleResi,
  deleteDuplicates, 
  resetAllData, 
  deleteResiByCategory,
  getStats,
  reorderRowNumbers,
  markAsSynced,
  exportToJSON,
  importFromJSON,
  ResiRecord 
} from '@/lib/db';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { CourierCategory, COURIER_CATEGORIES, tryDetectCategory, getCategoryConfig } from '@/lib/courierCategories';
import { soundManager } from '@/lib/soundManager';
import { exportToExcel } from '@/lib/excelExport';
import { syncToGoogleSheets, getGoogleSheetsUrl, runSyncDiagnostics, fetchSheetDataByDate } from '@/lib/googleSheetsSync';
import { printReport } from '@/lib/printUtils';
import { useToast } from '@/hooks/use-toast';
import { ToastAction } from '@/components/ui/toast';
import { useScanQueue } from '@/hooks/useScanQueue';
import { useGlobalScanCapture } from '@/hooks/useGlobalScanCapture';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { FlaskConical, UploadCloud, CalendarDays, ArrowLeft, RefreshCw, AlertTriangle } from 'lucide-react';



const Index = () => {
  const [records, setRecords] = useState<ResiRecord[]>([]);
  const [activeCategory, setActiveCategory] = useState<CourierCategory>('shopee');
  const [stats, setStats] = useState({
    total: 0,
    duplicates: 0,
    byCategory: {} as Record<CourierCategory, number>,
  });
  const [lastResult, setLastResult] = useState<{ success: boolean; isDuplicate: boolean } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{ synced: number; total: number; startTime: number } | null>(null);
  const activeCategoryRef = useRef(activeCategory);
  // Sync lock: ref update synchronous (tidak tunggu React re-render seperti setState)
  // Ini mencegah double-sync jika user klik cepat 2x atau ada race condition
  const syncInProgressRef = useRef(false);

  // === Watchlist state ===
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>(() => loadWatchlist());
  const [watchlistActive, setWatchlistActive] = useState(() => loadWatchlistActive());
  const [watchlistSaveToList, setWatchlistSaveToList] = useState(() => loadWatchlistSaveToList());
  const [watchlistAlertResi, setWatchlistAlertResi] = useState<string | null>(null);
  const [watchlistAlertSavedToList, setWatchlistAlertSavedToList] = useState(true);
  const watchlistRef = useRef(watchlist);
  const watchlistActiveRef = useRef(watchlistActive);
  const watchlistSaveToListRef = useRef(watchlistSaveToList);
  // Resi watchlist yang alert-nya sedang tampil. Selama tidak null → SEMUA scan dikunci.
  // Pakai ref (update synchronous) agar scan beruntun dari antrean langsung ikut terblokir.
  const watchlistAlertRef = useRef<string | null>(null);

  // === Search state ===
  const [searchTerms, setSearchTerms] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');

  // === Delete Confirmation Dialog state (1 resi atau beberapa resi sekaligus) ===
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);

  // === Archive / Sheet Date View Mode (tarik data dari Google Sheets per tanggal) ===
  const [viewingSheetDate, setViewingSheetDate] = useState<string | null>(null);
  const [sheetViewRecords, setSheetViewRecords] = useState<ResiRecord[]>([]);
  const [isFetchingSheetDate, setIsFetchingSheetDate] = useState(false);
  const [pendingJumpDate, setPendingJumpDate] = useState<string | null>(null);
  const viewingSheetDateRef = useRef(viewingSheetDate);
  const sheetViewRecordsRef = useRef(sheetViewRecords);

  const { toast } = useToast();

  // Keep ref in sync for use in callbacks
  useEffect(() => {
    activeCategoryRef.current = activeCategory;
  }, [activeCategory]);

  useEffect(() => {
    viewingSheetDateRef.current = viewingSheetDate;
  }, [viewingSheetDate]);

  useEffect(() => {
    sheetViewRecordsRef.current = sheetViewRecords;
  }, [sheetViewRecords]);

  // Keep watchlist refs in sync for use in processScan callback
  useEffect(() => {
    watchlistRef.current = watchlist;
    saveWatchlist(watchlist);
  }, [watchlist]);

  useEffect(() => {
    watchlistActiveRef.current = watchlistActive;
    saveWatchlistActive(watchlistActive);
  }, [watchlistActive]);

  useEffect(() => {
    watchlistSaveToListRef.current = watchlistSaveToList;
    saveWatchlistSaveToList(watchlistSaveToList);
  }, [watchlistSaveToList]);

  // Load data on mount
  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      const [allRecords, statsData] = await Promise.all([
        getAllResi(),
        getStats(),
      ]);
      setRecords(allRecords);
      setStats(statsData);
    } catch (error) {
      console.error('Error loading data:', error);
    }
  };

  // === Watchlist handlers ===
  const handleAddToWatchlist = useCallback((resiList: string[]) => {
    setWatchlist((prev) => {
      const existingSet = new Set(prev.map((item) => item.resi));
      const newItems: WatchlistItem[] = resiList
        .filter((resi) => !existingSet.has(resi))
        .map((resi) => ({
          resi,
          addedAt: Date.now(),
          found: false,
        }));
      const updated = [...prev, ...newItems];
      toast({
        title: 'Watchlist Diperbarui',
        description: `${newItems.length} resi ditambahkan ke watchlist (${resiList.length - newItems.length} sudah ada)`,
      });
      return updated;
    });
    // Auto-activate watchlist when items are added
    if (!watchlistActive) {
      setWatchlistActive(true);
    }
  }, [toast, watchlistActive]);

  const handleRemoveFromWatchlist = useCallback((resi: string) => {
    setWatchlist((prev) => prev.filter((item) => item.resi !== resi));
  }, []);

  const handleClearWatchlist = useCallback(() => {
    setWatchlist([]);
    toast({ title: 'Watchlist Dikosongkan', description: 'Semua resi di watchlist telah dihapus' });
  }, [toast]);

  const handleToggleWatchlist = useCallback(() => {
    setWatchlistActive((prev) => {
      const next = !prev;
      toast({
        title: next ? '🔴 Watchlist AKTIF' : 'Watchlist Dimatikan',
        description: next
          ? 'Setiap scan akan dicocokkan dengan watchlist'
          : 'Watchlist tidak aktif, scan berjalan normal',
      });
      return next;
    });
  }, [toast]);

  const handleToggleWatchlistSaveToList = useCallback(() => {
    setWatchlistSaveToList((prev) => {
      const next = !prev;
      toast({
        title: next ? 'Watchlist: Masuk ke List Scan' : 'Watchlist: Deteksi Saja',
        description: next
          ? 'Resi watchlist yang terdeteksi akan menyalakan alarm & masuk ke list scan'
          : 'Resi watchlist hanya menyalakan alarm tanpa masuk ke list scan',
      });
      return next;
    });
  }, [toast]);

  const handleDismissWatchlistAlert = useCallback(() => {
    watchlistAlertRef.current = null;
    soundManager.stopSiren();
    setWatchlistAlertResi(null);
  }, []);

  // Data aktif yang ditampilkan: jika sedang di Mode Arsip Sheet gunakan sheetViewRecords,
  // jika normal gunakan records lokal hari ini.
  const activeRecords = useMemo(() => {
    return viewingSheetDate ? sheetViewRecords : records;
  }, [viewingSheetDate, sheetViewRecords, records]);

  // Jumlah resi lokal yang belum tersync ke Google Sheets
  const unsyncedCount = useMemo(() => {
    return records.filter((r) => !r.syncedToSheet).length;
  }, [records]);

  // Jumlah resi susulan di Mode Arsip yang belum di-sync ke Google Sheets
  const unsyncedArchiveCount = useMemo(() => {
    return sheetViewRecords.filter((r) => !r.syncedToSheet).length;
  }, [sheetViewRecords]);

  // Filter records by category
  const filteredRecords = useMemo(() => {
    return activeRecords.filter(r => r.category === activeCategory);
  }, [activeRecords, activeCategory]);

  // Gabungkan semua chip pencarian + teks yang sedang diketik
  const allSearchQueries = useMemo(() => {
    const set = new Set<string>(searchTerms);
    const live = searchQuery.trim().toUpperCase();
    if (live) set.add(live);
    return Array.from(set);
  }, [searchTerms, searchQuery]);

  // Filter records based on search queries & scope
  const displayedRecords = useMemo(() => {
    if (allSearchQueries.length === 0) {
      return filteredRecords;
    }
    return activeRecords.filter((r) => {
      const upper = r.resi.toUpperCase();
      const matches = allSearchQueries.some((q) => upper.includes(q));
      if (searchScope === 'current') {
        return matches && r.category === activeCategory;
      }
      return matches;
    });
  }, [activeRecords, filteredRecords, activeCategory, allSearchQueries, searchScope]);

  // Category counts (mengikuti mode aktif: lokal atau arsip sheet)
  const categoryCounts = useMemo(() => {
    const counts: Record<CourierCategory, number> = {} as Record<CourierCategory, number>;
    for (const category of COURIER_CATEGORIES) {
      counts[category.id] = 0;
    }
    for (const record of activeRecords) {
      counts[record.category] = (counts[record.category] || 0) + 1;
    }
    return counts;
  }, [activeRecords]);

  // Stats aktif untuk StatsCard
  const activeStats = useMemo(() => {
    if (!viewingSheetDate) return stats;
    const duplicates = sheetViewRecords.filter((r) => r.isDuplicate).length;
    return {
      total: sheetViewRecords.length,
      duplicates,
      byCategory: categoryCounts,
    };
  }, [viewingSheetDate, stats, sheetViewRecords, categoryCounts]);

  const processScan = useCallback(async (resi: string): Promise<boolean> => {
    // === WATCHLIST LOCK ===
    // Selama alert watchlist tampil, semua scan diblokir (tidak disimpan).
    // Satu-satunya scan yang diterima: resi watchlist yang SAMA → menutup alert (konfirmasi).
    const lockedResi = watchlistAlertRef.current;
    if (lockedResi) {
      const scanned = resi.trim().toUpperCase();
      if (scanned === lockedResi) {
        // Konfirmasi: tutup alert, TIDAK disimpan lagi (sudah tersimpan di scan pertama)
        handleDismissWatchlistAlert();
        soundManager.playSuccess();
        toast({
          title: '✅ Watchlist Dikonfirmasi',
          description: `${scanned} sudah dipisahkan. Scan bisa dilanjutkan.`,
        });
      } else {
        soundManager.playReject();
        toast({
          title: '⛔ Scan Diblokir',
          description: `Selesaikan dulu paket watchlist ${lockedResi}. Scan ulang resi tersebut atau klik KONFIRMASI.`,
          variant: 'destructive',
        });
      }
      return false;
    }

    // === MODE ARSIP: TAMBAH RESI SUSULAN KE TANGGAL ARSIP ===
    const archiveDate = viewingSheetDateRef.current;
    if (archiveDate) {
      const trimmed = resi.trim().toUpperCase();
      if (!trimmed) return false;

      const currentTab = activeCategoryRef.current;
      const detected = tryDetectCategory(trimmed);
      const isAntarajaInstanConflict =
        currentTab === 'instan-sameday' && detected === 'anteraja';

      if (currentTab && detected && detected !== currentTab && !isAntarajaInstanConflict) {
        soundManager.playReject();
        toast({
          title: 'Salah Tab!',
          description: `Resi ini milik ${detected.toUpperCase()}, bukan ${currentTab.toUpperCase()}`,
          variant: 'destructive',
        });
        setLastResult({ success: false, isDuplicate: true });
        setTimeout(() => setLastResult(null), 1500);
        return false;
      }

      if (currentTab && detected === null) {
        const forcedConfig = getCategoryConfig(currentTab);
        const isStrictTab = forcedConfig.requiresPrefix || forcedConfig.digitsOnly;
        if (isStrictTab && currentTab !== 'spare') {
          soundManager.playReject();
          toast({
            title: 'Format Resi Tidak Cocok!',
            description: `Resi ${trimmed} tidak sesuai format tab ${forcedConfig.name}`,
            variant: 'destructive',
          });
          setLastResult({ success: false, isDuplicate: true });
          setTimeout(() => setLastResult(null), 1500);
          return false;
        }
      }

      const category: CourierCategory = isAntarajaInstanConflict
        ? currentTab
        : (detected || currentTab || 'spare');

      // Cek apakah resi sudah ada di sheet pada tanggal arsip ini
      const existingInArchive = sheetViewRecordsRef.current.find(
        (r) => r.resi.toUpperCase() === trimmed
      );
      if (existingInArchive) {
        soundManager.playDuplicateAlert();
        toast({
          title: 'Resi Sudah Ada di Tanggal Ini',
          description: `${trimmed} sudah tercatat di ${archiveDate} (Tab ${getCategoryConfig(existingInArchive.category).shortName} #${existingInArchive.rowNumber})`,
          variant: 'destructive',
        });
        setLastResult({ success: true, isDuplicate: true });
        setTimeout(() => setLastResult(null), 1500);
        return false;
      }

      // Hitung nomor urut lanjutan & timestamp di akhir tanggal arsip tersebut
      const sameCategoryRows = sheetViewRecordsRef.current.filter((r) => r.category === category);
      const maxNo = sameCategoryRows.reduce((max, r) => Math.max(max, r.rowNumber || 0), 0);
      const [y, m, d] = archiveDate.split('-').map(Number);
      const defaultMidDay = new Date(y, m - 1, d, 12, 0, 0).getTime();
      const endOfDay = new Date(y, m - 1, d, 23, 59, 59).getTime();
      const maxTs = sameCategoryRows.reduce((max, r) => Math.max(max, r.timestamp || 0), 0);
      const ts = maxTs > 0 ? Math.min(endOfDay, maxTs + 1000) : defaultMidDay;

      const newRecord: ResiRecord = {
        id: `susulan-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        resi: trimmed,
        category,
        timestamp: ts,
        isDuplicate: false,
        rowNumber: maxNo + 1,
        syncedToSheet: false,
      };

      const nextList = [...sheetViewRecordsRef.current, newRecord];
      sheetViewRecordsRef.current = nextList;
      setSheetViewRecords(nextList);

      soundManager.playSuccess();
      setLastResult({ success: true, isDuplicate: false });
      setTimeout(() => setLastResult(null), 1500);
      toast({
        title: `Resi Susulan #${newRecord.rowNumber} Ditambahkan`,
        description: `${trimmed} siap di-sync ke Sheet tanggal ${archiveDate}`,
      });
      return true;
    }

    try {
      const trimmedResi = resi.trim().toUpperCase();

      // === WATCHLIST CHECK (MODE DETEKSI SAJA — TIDAK MASUK LIST) ===
      // Jika opsi "Masuk ke List Scan" dimatikan, cek watchlist SEBELUM addResi
      // agar resi langsung memicu alarm tanpa masuk ke tabel/database scan.
      if (
        watchlistActiveRef.current &&
        watchlistRef.current.length > 0 &&
        !watchlistSaveToListRef.current
      ) {
        const watchlistMatch = checkWatchlist(trimmedResi, watchlistRef.current);
        if (watchlistMatch) {
          watchlistAlertRef.current = trimmedResi;
          setWatchlistAlertSavedToList(false);
          soundManager.playWatchlistSiren();
          setWatchlistAlertResi(trimmedResi);

          setWatchlist(prev =>
            prev.map(item =>
              item.resi === trimmedResi
                ? { ...item, found: true, foundAt: Date.now() }
                : item
            )
          );

          setLastResult({ success: true, isDuplicate: true });
          setTimeout(() => setLastResult(null), 3000);
          return false;
        }
      }

      const result = await addResi(resi, activeCategoryRef.current);
      
      if (result.isWrongCategory) {
        soundManager.playReject();
        toast({
          title: "Salah Tab!",
          description: `Resi ini milik ${result.detectedCategory?.toUpperCase()}, bukan ${activeCategoryRef.current.toUpperCase()}`,
          variant: "destructive",
        });
        setLastResult({ success: false, isDuplicate: false }); // bisa tambah field error di state jika diperlukan, tapi success: false sudah memunculkan merah (atau kita butuh shake)
        // Kita trigger shake lewat lastResult
        setLastResult({ success: false, isDuplicate: true }); // hack sementara agar komponen ScanInput mendeteksi error dan shake
        setTimeout(() => setLastResult(null), 1500);
        return false;
      }
      
      const { record, isDuplicate } = result as { record: ResiRecord; isDuplicate: boolean };
      
      setRecords(prev => [...prev, record]);
      setStats(prev => ({
        total: prev.total + 1,
        duplicates: prev.duplicates + (isDuplicate ? 1 : 0),
        byCategory: {
          ...prev.byCategory,
          [record.category]: (prev.byCategory[record.category] || 0) + 1,
        },
      }));
      
      // === WATCHLIST CHECK (MODE MASUK KE LIST SCAN) ===
      // Cek apakah resi yang baru discan ada di watchlist
      // Ini dilakukan SEBELUM suara duplikat agar siren menang (prioritas lebih tinggi)
      if (watchlistActiveRef.current && watchlistRef.current.length > 0) {
        const watchlistMatch = checkWatchlist(trimmedResi, watchlistRef.current);
        if (watchlistMatch) {
          // 🚨 MATCH! Bunyikan siren dan tampilkan alert besar
          watchlistAlertRef.current = trimmedResi; // 🔒 kunci semua scan berikutnya
          setWatchlistAlertSavedToList(true);
          soundManager.playWatchlistSiren();
          setWatchlistAlertResi(trimmedResi);
          
          // Mark as found di watchlist
          setWatchlist(prev =>
            prev.map(item =>
              item.resi === trimmedResi
                ? { ...item, found: true, foundAt: Date.now() }
                : item
            )
          );
          
          setLastResult({ success: true, isDuplicate: true }); // trigger visual shake
          setTimeout(() => setLastResult(null), 3000); // lebih lama agar user sempat lihat
          return true; // tetap hitung sebagai scan berhasil
        }
      }
      
      setLastResult({ success: true, isDuplicate });
      
      if (isDuplicate) {
        soundManager.playDuplicateAlert();
        toast({
          title: "Resi Duplikat!",
          description: `${resi} sudah pernah diinput sebelumnya`,
          variant: "destructive",
        });
      } else {
        soundManager.playSuccess();
      }
      
      // Reset result indicator after delay
      setTimeout(() => setLastResult(null), 1500);
      // Hanya resi yang BUKAN wrong category yang dihitung sebagai terscan
      // Duplikat tetap dihitung karena resi valid (hanya sudah ada sebelumnya)
      return !isDuplicate;
    } catch (error) {
      console.error('Error adding resi:', error);
      soundManager.playError();
      return false;
    }
  }, [toast, handleDismissWatchlistAlert]);

  // Scan queue for handling rapid scanning
  const { addToQueue, queueLength, isProcessing: isQueueProcessing, processedCount, resetCount } = useScanQueue({
    onProcess: processScan,
    debounceMs: 30,
  });

  // Global keyboard capture for barcode scanner (works even when input not focused)
  useGlobalScanCapture({
    onScan: addToQueue,
    enabled: !isLoading && !isFetchingSheetDate,
    minLength: 5,
    maxGapMs: 50,
  });

  // Handle single scan from input
  const handleScan = useCallback((resi: string) => {
    addToQueue(resi);
  }, [addToQueue]);

  const handleBulkUpload = useCallback(async (resiList: string[]) => {
    // Bulk upload juga diblokir selama alert watchlist tampil
    if (watchlistAlertRef.current) {
      soundManager.playReject();
      toast({
        title: '⛔ Upload Diblokir',
        description: `Selesaikan dulu paket watchlist ${watchlistAlertRef.current}.`,
        variant: 'destructive',
      });
      return;
    }
    // Jika sedang di Mode Arsip, proses satu per satu sebagai resi susulan
    if (viewingSheetDate) {
      let added = 0;
      for (const item of resiList) {
        const ok = await processScan(item);
        if (ok) added++;
      }
      if (added > 0) {
        toast({
          title: 'Resi Susulan Ditambahkan',
          description: `${added} resi siap di-sync ke tanggal ${viewingSheetDate}`,
        });
      }
      return;
    }
    setIsLoading(true);
    try {
      // Pass activeCategory to force all bulk resi into current tab's category
      const { records: newRecords, duplicates, rejected } = await addBulkResi(resiList, activeCategory);
      
      setRecords(prev => [...prev, ...newRecords]);
      await loadData(); // Refresh stats
      
      if (rejected > 0) {
        toast({
          title: "Beberapa Resi Ditolak",
          description: `${newRecords.length} berhasil, ${duplicates} duplikat, ${rejected} ditolak karena salah kurir`,
          variant: "destructive",
        });
        soundManager.playReject();
      } else {
        toast({
          title: "Upload Berhasil",
          description: `${newRecords.length} resi ditambahkan (${duplicates} duplikat)`,
        });
        
        if (duplicates > 0) {
          soundManager.playDuplicateAlert();
        } else {
          soundManager.playSuccess();
        }
      }
    } catch (error) {
      console.error('Error bulk upload:', error);
      toast({
        title: "Upload Gagal",
        description: "Terjadi kesalahan saat memproses file",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [toast, activeCategory]);

  // Buka dialog konfirmasi hapus untuk 1 resi
  const handleRequestDelete = useCallback((id: string) => {
    setPendingDeleteIds([id]);
  }, []);

  // Buka dialog konfirmasi hapus untuk beberapa resi sekaligus (checklist)
  const handleRequestDeleteMultiple = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setPendingDeleteIds(ids);
  }, []);

  // Daftar record yang sedang menunggu konfirmasi hapus (untuk ditampilkan di dialog)
  const pendingDeleteRecords = useMemo(() => {
    if (pendingDeleteIds.length === 0) return [];
    const idSet = new Set(pendingDeleteIds);
    return records.filter((r) => idSet.has(r.id));
  }, [records, pendingDeleteIds]);

  // Eksekusi hapus setelah user klik konfirmasi di pop-up AlertDialog
  const handleConfirmDelete = useCallback(async () => {
    if (pendingDeleteIds.length === 0) return;
    const idsToDelete = [...pendingDeleteIds];
    setPendingDeleteIds([]);

    try {
      if (idsToDelete.length === 1) {
        const id = idsToDelete[0];
        const targetRecord = records.find(r => r.id === id);
        await deleteResi(id);
        await loadData();

        toast({
          title: "Resi Berhasil Dihapus",
          description: targetRecord ? `Resi ${targetRecord.resi} telah dihapus` : "Resi telah dihapus",
        });
      } else {
        const count = await deleteMultipleResi(idsToDelete);
        await loadData();

        toast({
          title: "Resi Berhasil Dihapus",
          description: `${count} resi yang dipilih telah dihapus`,
        });
      }
      soundManager.playSuccess();
    } catch (error) {
      console.error('Error deleting record(s):', error);
      toast({
        title: "Gagal Menghapus Resi",
        description: error instanceof Error ? error.message : "Terjadi kesalahan",
        variant: "destructive",
      });
    }
  }, [pendingDeleteIds, records, toast]);

  // Handle delete all duplicates
  const handleDeleteDuplicates = useCallback(async () => {
    setIsLoading(true);
    try {
      const count = await deleteDuplicates();
      await loadData();
      
      toast({
        title: "Duplikat Dihapus",
        description: `${count} resi duplikat telah dihapus`,
      });
    } catch (error) {
      console.error('Error deleting duplicates:', error);
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  // Handle reset all data
  const handleReset = useCallback(async () => {
    setIsLoading(true);
    try {
      await resetAllData();
      setRecords([]);
      setStats({ total: 0, duplicates: 0, byCategory: {} as Record<CourierCategory, number> });
      
      toast({
        title: "Data Direset",
        description: "Semua data telah dihapus",
      });
    } catch (error) {
      console.error('Error resetting data:', error);
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  // Handle reset current category
  const handleResetCategory = useCallback(async () => {
    setIsLoading(true);
    try {
      const deletedCount = await deleteResiByCategory(activeCategory);
      await loadData();
      
      toast({
        title: "Data Tab Direset",
        description: `${deletedCount} resi di tab ini berhasil dihapus`,
      });
      soundManager.playSuccess();
    } catch (error) {
      console.error('Error resetting category data:', error);
      toast({
        title: "Gagal",
        description: "Gagal mereset data tab",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [activeCategory, toast, loadData]);

  // Handle export to Excel (mengikuti data yang sedang tampil: lokal atau arsip sheet)
  const handleExportExcel = useCallback(async () => {
    try {
      await exportToExcel(activeRecords);
      toast({
        title: "Export Berhasil",
        description: viewingSheetDate
          ? `File Excel data sheet tanggal ${viewingSheetDate} telah diunduh`
          : "File Excel telah diunduh",
      });
    } catch (error) {
      console.error('Error exporting:', error);
      toast({
        title: "Export Gagal",
        description: "Terjadi kesalahan saat export file",
        variant: "destructive",
      });
    }
  }, [activeRecords, viewingSheetDate, toast]);

  // Handle sync to Google Sheets
  const runGoogleSheetsSync = useCallback(async (mode: 'normal' | 'force'): Promise<boolean> => {
    // ✅ Guard: cegah double-sync. Ref update synchronous, tidak perlu tunggu re-render.
    if (syncInProgressRef.current) {
      toast({
        title: '⏳ Sync Sedang Berjalan',
        description: 'Tunggu proses sync selesai sebelum menjalankan sync lagi.',
      });
      return false;
    }
    syncInProgressRef.current = true;
    setIsLoading(true);
    const startTime = Date.now();
    setSyncProgress({ synced: 0, total: 0, startTime });

    try {
      const force = mode === 'force';
      const inArchiveMode = Boolean(viewingSheetDate);
      const sourceRecords = inArchiveMode ? sheetViewRecords : records;
      const unsyncedRecords = sourceRecords.filter(r => !r.syncedToSheet);

      // Kalau semua sudah ditandai synced
      if (!force && unsyncedRecords.length === 0) {
        if (inArchiveMode) {
          toast({
            title: 'Semua Resi Susulan Tersync',
            description: `Tidak ada resi susulan baru untuk tanggal ${viewingSheetDate}.`,
          });
        } else {
          toast({
            title: 'Semua sudah tersinkron',
            description:
              'Semua data sudah ditandai synced. Jika Google Sheets masih kosong, klik "Sync Ulang" untuk kirim ulang semua data.',
            action: (
              <ToastAction altText="Sync ulang semua" onClick={() => runGoogleSheetsSync('force')}>
                Sync Ulang Semua
              </ToastAction>
            ),
          });
        }
        setIsLoading(false);
        setSyncProgress(null);
        return true;
      }

      const targetRecords = inArchiveMode
        ? unsyncedRecords
        : (force ? records : unsyncedRecords);

      console.log(`[Index] Sync mode: ${mode} (archive=${inArchiveMode}), targetRecords: ${targetRecords.length}`);
      const categoryCount = targetRecords.reduce((acc, r) => {
        acc[r.category] = (acc[r.category] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);
      console.log('[Index] Category breakdown:', categoryCount);

      const result = await syncToGoogleSheets(
        targetRecords,
        (synced, total) => {
          setSyncProgress({ synced, total, startTime });
        },
        { force: inArchiveMode ? false : force }
      );

      // Mark as synced jika berhasil (cek success, tidak tergantung syncedCount > 0)
      if (result.success && targetRecords.length > 0) {
        const syncedIds = targetRecords.map(r => r.id);
        if (inArchiveMode) {
          const nextArchive = sheetViewRecords.map(r =>
            syncedIds.includes(r.id) ? { ...r, syncedToSheet: true } : r
          );
          sheetViewRecordsRef.current = nextArchive;
          setSheetViewRecords(nextArchive);
        } else {
          await markAsSynced(syncedIds);
          setRecords(prev => prev.map(r => (syncedIds.includes(r.id) ? { ...r, syncedToSheet: true } : r)));
        }
      }

      if (result.success) {
        // Buat deskripsi dengan breakdown per sheet
        let desc = `${result.syncedCount ?? targetRecords.length} resi dikirim.`;
        if (result.detail && Object.keys(result.detail).length > 0) {
          const breakdown = Object.entries(result.detail)
            .map(([sheet, count]) => `${sheet}:${count}`)
            .join(', ');
          desc += ` (${breakdown})`;
        }
        toast({
          title: '✅ Sync Berhasil',
          description: desc,
          action: (
            <ToastAction altText="Buka sheet" onClick={() => window.open(getGoogleSheetsUrl(), '_blank')}>
              Buka Sheet
            </ToastAction>
          ),
        });
        return true;
      } else {
        toast({
          title: '❌ Sync Gagal',
          description: result.message,
          variant: 'destructive',
        });
        return false;
      }
    } catch (error) {
      console.error('Error syncing:', error);
      toast({
        title: '❌ Sync Gagal',
        description: error instanceof Error ? error.message : 'Terjadi kesalahan saat sync',
        variant: 'destructive',
      });
      return false;
    } finally {
      syncInProgressRef.current = false; // ✅ Selalu reset lock di finally
      setIsLoading(false);
      setSyncProgress(null);
    }
  }, [records, sheetViewRecords, viewingSheetDate, toast]);

  // Tarik data tanggal tertentu dari Google Sheets
  const loadSheetDataForDate = useCallback(async (dateKey: string) => {
    setIsFetchingSheetDate(true);
    try {
      const res = await fetchSheetDataByDate(dateKey);
      if (!res.success) {
        toast({
          title: '❌ Gagal Tarik Data Sheet',
          description: res.error || 'Tidak dapat mengambil data tanggal tersebut',
          variant: 'destructive',
        });
        return;
      }
      setSheetViewRecords(res.records);
      setViewingSheetDate(dateKey);
      toast({
        title: `📅 Data Sheet ${dateKey}`,
        description: res.records.length > 0
          ? `Berhasil memuat ${res.records.length} resi dari Google Sheets`
          : `Tidak ada data resi pada tanggal ${dateKey} di Google Sheets`,
      });
    } finally {
      setIsFetchingSheetDate(false);
    }
  }, [toast]);

  // Dipanggil saat user memilih tanggal di date picker
  const handleSelectArchiveDate = useCallback((dateKey: string) => {
    if (!dateKey) return;
    // Jika masih ada data lokal (hari ini) atau resi susulan arsip yang belum tersync, peringatkan dulu!
    if ((!viewingSheetDate && unsyncedCount > 0) || (viewingSheetDate && unsyncedArchiveCount > 0)) {
      setPendingJumpDate(dateKey);
      return;
    }
    loadSheetDataForDate(dateKey);
  }, [viewingSheetDate, unsyncedCount, unsyncedArchiveCount, loadSheetDataForDate]);

  // Keluar dari mode arsip, kembali ke data scan hari ini
  const handleExitArchiveMode = useCallback(() => {
    if (unsyncedArchiveCount > 0) {
      setPendingJumpDate('__EXIT__');
      return;
    }
    setViewingSheetDate(null);
    setSheetViewRecords([]);
  }, [unsyncedArchiveCount]);

  // Sync dulu lalu buka tanggal / keluar arsip dari dialog peringatan
  const handleSyncThenOpenDate = useCallback(async () => {
    if (!pendingJumpDate) return;
    const target = pendingJumpDate;
    setPendingJumpDate(null);
    const ok = await runGoogleSheetsSync('normal');
    if (ok) {
      if (target === '__EXIT__') {
        setViewingSheetDate(null);
        setSheetViewRecords([]);
      } else {
        await loadSheetDataForDate(target);
      }
    }
  }, [pendingJumpDate, runGoogleSheetsSync, loadSheetDataForDate]);

  // Hapus 1 resi susulan yang belum di-sync di Mode Arsip
  const handleDeleteArchiveItem = useCallback((id: string) => {
    const target = sheetViewRecords.find((r) => r.id === id);
    if (!target) return;
    if (target.syncedToSheet) {
      toast({
        title: 'Sudah Ada di Google Sheets',
        description: 'Data yang sudah tersimpan di Sheet tidak bisa dihapus dari Mode Arsip. Hapus langsung di Spreadsheet jika perlu.',
      });
      return;
    }
    const next = sheetViewRecords.filter((r) => r.id !== id);
    sheetViewRecordsRef.current = next;
    setSheetViewRecords(next);
    toast({
      title: 'Resi Susulan Dihapus',
      description: `${target.resi} dibatalkan dari daftar susulan`,
    });
  }, [sheetViewRecords, toast]);

  const handleSyncGoogleSheets = useCallback(async () => {
    await runGoogleSheetsSync('normal');
  }, [runGoogleSheetsSync]);

  const handleForceSyncGoogleSheets = useCallback(async () => {
    await runGoogleSheetsSync('force');
  }, [runGoogleSheetsSync]);

  // Handle diagnostics sync
  const handleDiagnostics = useCallback(async () => {
    setIsLoading(true);
    try {
      toast({ title: '🔍 Menjalankan Diagnostik...', description: 'Mengecek kondisi Google Sheets & Apps Script' });
      const result = await runSyncDiagnostics();
      
      console.log('[Diagnostics] Full result:', result);

      if (!result.success) {
        toast({
          title: '❌ Diagnostik Gagal',
          description: result.errorMessage || 'Tidak dapat terhubung ke Apps Script',
          variant: 'destructive',
        });
        return;
      }

      const sheetsFound = result.sheetNames || [];
      const missing = result.missingSheets || [];
      const lastNums = result.lastNumbers || {};

      // Cek apakah ANTERAJA ditemukan
      const anterajaFound = sheetsFound.some(s => s.toUpperCase() === 'ANTERAJA');
      const anterajaLastNum = lastNums['ANTERAJA'] ?? lastNums['anteraja'] ?? 'N/A';

      if (missing.length > 0) {
        toast({
          title: '⚠️ Sheet Tidak Ditemukan!',
          description: `Sheet HILANG: ${missing.join(', ')}. Sheet ada: ${sheetsFound.join(', ') || 'kosong'}. Cek Console (F12) untuk detail.`,
          variant: 'destructive',
        });
      } else if (!anterajaFound) {
        toast({
          title: '⚠️ ANTERAJA Tidak Terdeteksi',
          description: `Sheet terbaca: ${sheetsFound.join(', ') || '(kosong)'}. ANTERAJA tidak ada — tambahkan tab "ANTERAJA" di spreadsheet!`,
          variant: 'destructive',
        });
      } else {
        toast({
          title: '✅ Diagnostik OK',
          description: `ANTERAJA ditemukan (row terakhir: ${anterajaLastNum}). Semua sheet: ${sheetsFound.join(', ')}. Cek Console untuk detail.`,
          action: (
            <ToastAction altText="Buka sheet" onClick={() => window.open(getGoogleSheetsUrl(), '_blank')}>
              Buka Sheet
            </ToastAction>
          ),
        });
      }
    } catch (error) {
      console.error('Error diagnostics:', error);
      toast({
        title: '❌ Diagnostik Error',
        description: error instanceof Error ? error.message : 'Error tidak diketahui',
        variant: 'destructive',
      });
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  // Handle print report
  const handlePrintReport = useCallback(() => {
    printReport(filteredRecords, activeCategory);
  }, [filteredRecords, activeCategory]);

  // Handle export JSON
  const handleExportJSON = useCallback(async () => {
    try {
      const jsonData = await exportToJSON();
      const blob = new Blob([jsonData], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `resi-backup-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      toast({
        title: "Backup Berhasil",
        description: "File JSON telah diunduh",
      });
    } catch (error) {
      console.error('Error exporting JSON:', error);
      toast({
        title: "Backup Gagal",
        description: "Terjadi kesalahan saat export",
        variant: "destructive",
      });
    }
  }, [toast]);

  // Handle import JSON
  const handleImportJSON = useCallback(async (file: File) => {
    setIsLoading(true);
    try {
      const text = await file.text();
      const { imported, skipped } = await importFromJSON(text);
      await loadData();
      
      toast({
        title: "Restore Berhasil",
        description: `${imported} resi ditambahkan, ${skipped} dilewati (sudah ada)`,
      });
    } catch (error) {
      console.error('Error importing JSON:', error);
      toast({
        title: "Restore Gagal",
        description: error instanceof Error ? error.message : "Format file tidak valid",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  // Generate dummy test data (only for 'spare' category)
  const handleGenerateTestData = useCallback(async () => {
    if (activeCategory !== 'spare') return;
    
    setIsLoading(true);
    try {
      const testResiList = Array.from({ length: 50 }, (_, i) => 
        `TEST${Date.now()}${String(i + 1).padStart(4, '0')}`
      );
      
      const { records: newRecords } = await addBulkResi(testResiList, 'spare');
      setRecords(prev => [...prev, ...newRecords]);
      await loadData();
      
      toast({
        title: "Test Data Dibuat",
        description: `${newRecords.length} resi dummy ditambahkan ke tab Lainnya`,
      });
    } catch (error) {
      console.error('Error generating test data:', error);
      toast({
        title: "Gagal",
        description: "Terjadi kesalahan saat membuat data test",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [activeCategory, toast]);

  return (
    <div className="h-screen flex flex-col bg-background overflow-hidden">
      {/* Header — nameplate mesin */}
      <header className="shrink-0 z-50 bg-[hsl(var(--ink))] text-[hsl(var(--ink-foreground))]">
        <div className="container max-w-7xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-sm bg-primary flex items-center justify-center border-2 border-[hsl(var(--ink-foreground)/0.25)] shrink-0">
                <span className="font-display font-bold text-base sm:text-lg text-primary-foreground leading-none">BLP</span>
              </div>
              <div className="min-w-0">
                <h1 className="font-display font-bold uppercase tracking-wide text-lg sm:text-xl leading-none truncate">
                  Scan Kurir Surabaya
                </h1>
                <p className="font-mono text-[10px] sm:text-xs text-[hsl(var(--ink-foreground)/0.65)] mt-1 truncate">
                  Scan &amp; Kelola Resi
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap justify-end">
              {/* Date Picker: Tarik Data dari Google Sheets per Tanggal */}
              <div className="flex items-center gap-1.5 rounded-md border border-[hsl(var(--ink-foreground)/0.25)] bg-[hsl(var(--ink-foreground)/0.08)] px-2 py-1">
                <CalendarDays className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="hidden md:inline text-[11px] font-medium text-[hsl(var(--ink-foreground)/0.8)]">
                  Arsip Sheet:
                </span>
                <input
                  type="date"
                  value={viewingSheetDate || ''}
                  max={new Date().toISOString().split('T')[0]}
                  disabled={isFetchingSheetDate || isLoading}
                  onChange={(e) => handleSelectArchiveDate(e.target.value)}
                  className="bg-transparent text-xs font-mono text-[hsl(var(--ink-foreground))] focus:outline-none cursor-pointer [color-scheme:dark]"
                  title="Pilih tanggal untuk menarik data dari Google Sheets"
                />
                {isFetchingSheetDate && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-primary shrink-0" />
                )}
              </div>

              <ActionButtons
                onExportExcel={handleExportExcel}
                onSyncGoogleSheets={handleSyncGoogleSheets}
                onForceSyncGoogleSheets={handleForceSyncGoogleSheets}
                onDiagnostics={handleDiagnostics}
                onDeleteDuplicates={handleDeleteDuplicates}
                onReset={handleReset}
                onPrintReport={handlePrintReport}
                onExportJSON={handleExportJSON}
                onImportJSON={handleImportJSON}
                duplicateCount={activeStats.duplicates}
                isLoading={isLoading || isFetchingSheetDate}
                activeCategoryName={COURIER_CATEGORIES.find(c => c.id === activeCategory)?.name || 'Aktif'}
                onResetCategory={handleResetCategory}
              />
            </div>
          </div>
        </div>
      </header>


      {/* Sync Progress Popup — bottom right, bergaya toast */}
      {syncProgress && (
        <div
          className="fixed bottom-4 right-4 z-[110] w-[340px] rounded-md border bg-background shadow-xl"
          style={{
            animation: 'slide-in-from-bottom 0.2s ease-out',
          }}
        >
          {/* Header popup */}
          <div className="flex items-center gap-2.5 px-4 pt-4 pb-2">
            <UploadCloud className="h-4 w-4 text-primary shrink-0 animate-pulse" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold leading-tight">Mengirim ke Google Sheets...</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {syncProgress.total.toLocaleString()} resi
              </p>
            </div>
          </div>

          {/* Indeterminate progress bar — shimmer animasi */}
          <div className="px-4 pb-4">
            <div className="relative h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="absolute inset-y-0 rounded-full bg-primary"
                style={{
                  width: '40%',
                  animation: 'sync-shimmer 1.4s ease-in-out infinite',
                }}
              />
            </div>
          </div>

          <style>{`
            @keyframes sync-shimmer {
              0%   { left: -40%; }
              100% { left: 100%; }
            }
          `}</style>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0 container max-w-7xl mx-auto px-3 sm:px-4 pt-4 sm:pt-5 pb-4 sm:pb-5">
        {/* Banner Mode Arsip Google Sheets */}
        {viewingSheetDate && (
          <div className="shrink-0 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-amber-500/60 bg-amber-500/10 px-3.5 py-2.5 text-xs sm:text-sm">
            <div className="flex items-center gap-2 min-w-0">
              <CalendarDays className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-semibold text-foreground">
                Mode Lihat Arsip Google Sheets — Tanggal:{' '}
                <span className="font-mono font-bold text-amber-700 dark:text-amber-300">
                  {viewingSheetDate}
                </span>
              </span>
              <span className="text-muted-foreground font-mono text-xs">
                ({sheetViewRecords.length} resi)
              </span>
              {unsyncedArchiveCount > 0 && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-primary/15 text-primary border border-primary/30">
                  {unsyncedArchiveCount} susulan belum sync
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {unsyncedArchiveCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSyncGoogleSheets}
                  disabled={isLoading || isFetchingSheetDate}
                  className="h-7 px-3 text-xs gap-1.5 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  Sync Resi Susulan ({unsyncedArchiveCount})
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => loadSheetDataForDate(viewingSheetDate)}
                disabled={isFetchingSheetDate}
                className="h-7 px-2.5 text-xs gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isFetchingSheetDate ? 'animate-spin' : ''}`} />
                Muat Ulang
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleExitArchiveMode}
                className="h-7 px-3 text-xs gap-1.5 font-semibold"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Kembali ke Scan Hari Ini
              </Button>
            </div>
          </div>
        )}

        {/* Category Tabs - Full Width at Top */}
        <div className="shrink-0 mb-3 sm:mb-4">
          <CategoryTabs
            activeCategory={activeCategory}
            onCategoryChange={setActiveCategory}
            counts={categoryCounts}
          />
        </div>

        <div className="grid lg:grid-cols-12 gap-3 sm:gap-4 flex-1 min-h-0">
          {/* Left Column - Input & Stats */}
          <div className="lg:col-span-4 space-y-3 sm:space-y-4 overflow-y-auto pr-1">
            <ScanInput
              onScan={handleScan}
              onBulkUpload={handleBulkUpload}
              disabled={isLoading || isFetchingSheetDate}
              lastResult={lastResult}
              activeCategory={activeCategory}
              queueLength={queueLength}
              processedCount={processedCount}
              onResetCount={resetCount}
              archiveDate={viewingSheetDate}
            />
            
            {/* Test Data Button - Only for 'spare' category */}
            {activeCategory === 'spare' && (
              <Button
                onClick={handleGenerateTestData}
                disabled={isLoading}
                variant="outline"
                className="w-full gap-2 border-dashed"
              >
                <FlaskConical className="w-4 h-4" />
                Generate 50 Data Test (untuk testing sync)
              </Button>
            )}
            
            <StatsCard
              total={activeStats.total}
              duplicates={activeStats.duplicates}
              byCategory={categoryCounts}
            />

            {/* Watchlist Panel (Paket Salah / Buronan) */}
            <WatchlistPanel
              watchlist={watchlist}
              onAddToWatchlist={handleAddToWatchlist}
              onRemoveFromWatchlist={handleRemoveFromWatchlist}
              onClearWatchlist={handleClearWatchlist}
              onToggleWatchlist={handleToggleWatchlist}
              isActive={watchlistActive}
              saveToList={watchlistSaveToList}
              onToggleSaveToList={handleToggleWatchlistSaveToList}
            />
          </div>

          {/* Right Column - Data Table & Search */}
          <div className="lg:col-span-8 flex flex-col min-h-0 gap-2.5">
            <SearchResi
              records={activeRecords}
              searchTerms={searchTerms}
              onSearchTermsChange={setSearchTerms}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchScope={searchScope}
              onScopeChange={setSearchScope}
              activeCategory={activeCategory}
              onJumpToCategory={setActiveCategory}
              onDeleteSingle={viewingSheetDate ? undefined : handleRequestDelete}
              onDeleteMultiple={viewingSheetDate ? undefined : handleRequestDeleteMultiple}
            />

            <div className="flex-1 min-h-0">
              <ResiTable
                records={displayedRecords}
                onDelete={viewingSheetDate ? handleDeleteArchiveItem : handleRequestDelete}
                onDeleteMultiple={viewingSheetDate ? undefined : handleRequestDeleteMultiple}
                showCategory={searchScope === 'all' && allSearchQueries.length > 0}
                searchQuery={searchQuery}
                searchQueries={allSearchQueries}
                onClearSearch={() => {
                  setSearchQuery('');
                  setSearchTerms([]);
                }}
              />
            </div>
          </div>
        </div>
      </main>

      {/* Peringatan Sync Dulu Sebelum Loncat ke Tanggal Sheet Tertentu */}
      <AlertDialog
        open={pendingJumpDate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingJumpDate(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              Ada {viewingSheetDate ? unsyncedArchiveCount : unsyncedCount} Resi Belum Tersync!
            </AlertDialogTitle>
            <AlertDialogDescription>
              {viewingSheetDate ? (
                <>
                  Masih ada <b>{unsyncedArchiveCount} resi susulan</b> di tanggal{' '}
                  <span className="font-mono font-bold text-foreground">{viewingSheetDate}</span> yang belum
                  dikirim ke Google Sheets. Jika keluar sekarang tanpa sync, resi susulan tersebut akan hilang.
                </>
              ) : (
                <>
                  Masih ada <b>{unsyncedCount} resi</b> di sesi scan hari ini yang belum dikirim ke Google Sheets.
                  Sebaiknya lakukan <b>Sync</b> terlebih dahulu sebelum membuka data arsip tanggal{' '}
                  <span className="font-mono font-bold text-foreground">{pendingJumpDate}</span>.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const target = pendingJumpDate;
                setPendingJumpDate(null);
                if (target === '__EXIT__') {
                  setViewingSheetDate(null);
                  setSheetViewRecords([]);
                } else if (target) {
                  loadSheetDataForDate(target);
                }
              }}
            >
              {pendingJumpDate === '__EXIT__' ? 'Keluar Tanpa Sync' : 'Tetap Buka Tanpa Sync'}
            </Button>
            <AlertDialogAction onClick={handleSyncThenOpenDate}>
              {pendingJumpDate === '__EXIT__' ? 'Sync Dulu & Kembali' : 'Sync Dulu & Buka Tanggal'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation Dialog (Single & Multiple Resi) */}
      <AlertDialog
        open={pendingDeleteIds.length > 0}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteIds([]);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDeleteIds.length === 1
                ? 'Hapus Resi Ini?'
                : `Hapus ${pendingDeleteIds.length} Resi Terpilih?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                {pendingDeleteIds.length === 1 ? (
                  <p>
                    Tindakan ini akan menghapus resi{' '}
                    <span className="font-mono font-bold text-foreground">
                      {pendingDeleteRecords[0]?.resi || ''}
                    </span>{' '}
                    dari database. Nomor urut akan disesuaikan kembali secara otomatis.
                  </p>
                ) : (
                  <>
                    <p>
                      Tindakan ini akan menghapus{' '}
                      <b className="text-foreground">{pendingDeleteIds.length} resi</b> yang dipilih dari database:
                    </p>
                    <div className="max-h-36 overflow-y-auto rounded-md border bg-muted/40 p-2 font-mono text-xs text-foreground space-y-1">
                      {pendingDeleteRecords.slice(0, 20).map((r) => (
                        <div key={r.id} className="flex items-center justify-between">
                          <span>#{r.rowNumber} — {r.resi}</span>
                          <span className="text-[10px] uppercase text-muted-foreground">{r.category}</span>
                        </div>
                      ))}
                      {pendingDeleteRecords.length > 20 && (
                        <div className="text-muted-foreground italic pt-1">
                          ...dan {pendingDeleteRecords.length - 20} resi lainnya
                        </div>
                      )}
                    </div>
                    <p className="text-xs">
                      Nomor urut resi yang tersisa akan disesuaikan kembali secara otomatis.
                    </p>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {pendingDeleteIds.length === 1
                ? 'Ya, Hapus Resi'
                : `Ya, Hapus (${pendingDeleteIds.length})`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Watchlist Alert Modal — Bunyi Siren & Flashing Overlay */}
      {watchlistAlertResi && (
        <WatchlistAlert
          resi={watchlistAlertResi}
          onDismiss={handleDismissWatchlistAlert}
          savedToList={watchlistAlertSavedToList}
        />
      )}
    </div>
  );
};

export default Index;
