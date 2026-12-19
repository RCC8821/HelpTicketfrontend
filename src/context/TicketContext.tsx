


import React, { createContext, useCallback, useContext, useState, useRef } from 'react';
import { api } from '../services/api';

interface TicketContextType {
  tickets: any[];
  // ✅ Added revised here
  counts: { action: number; raised: number; assigned: number; revised: number };
  stats: any;
  loading: boolean;
  dropdowns: { locations: string[]; pcs: string[]; solvers: string[] };
  loadingDropdowns: boolean;
  fetchTickets: (userName: string, filterType: string, forceRefresh?: boolean) => Promise<any>;
  fetchDropdowns: (forceRefresh?: boolean) => Promise<any>;
  clearCache: () => void;
}

type CacheEntry = { data: any[]; counts: any; stats: any; version: string | null; checkedAt: number };
const EMPTY_COUNTS = { action: 0, raised: 0, assigned: 0, revised: 0 };
const EMPTY_STATS = { weekRaised: 0, monthRaised: 0, weekSolved: 0, monthSolved: 0 };
const RECHECK_AFTER_MS = 5000; // abhi-abhi check hua ho to dobara API hit nahi

const TicketContext = createContext<TicketContextType | undefined>(undefined);

export function TicketProvider({ children }: { children: React.ReactNode }) {
  const [tickets, setTickets] = useState<any[]>([]);
  // ✅ Added revised: 0
  const [counts, setCounts] = useState({ action: 0, raised: 0, assigned: 0, revised: 0 });
  const [stats, setStats] = useState({ weekRaised: 0, monthRaised: 0, weekSolved: 0, monthSolved: 0 });
  const [loading, setLoading] = useState(false);
  
  const [dropdowns, setDropdowns] = useState<{ locations: string[]; pcs: string[]; solvers: string[] }>({ locations: [], pcs: [], solvers: [] });
  const [loadingDropdowns, setLoadingDropdowns] = useState(true);

  const cache = useRef<Map<string, CacheEntry>>(new Map());
  const inFlight = useRef<Set<string>>(new Set());
  const latestRequest = useRef<Map<string, number>>(new Map());
  const requestCounter = useRef(0);
  const activeKey = useRef('');
  const lastUser = useRef('');
  const changedAt = useRef(0); // app se ticket bana/update hua to agla load seedha sheet se

  // Cache wala data turant dikhao, phir peeche se sirf poocho ki sheet badli ya nahi.
  // Poora data tabhi aata hai jab sheet sach me badli ho (ya forceRefresh ho).
  const fetchTickets = useCallback(async (userName: string, filterType: string, forceArg = false) => {
    const key = `${userName}_${filterType}`;
    activeKey.current = key;

    const show = (e: CacheEntry) => { setTickets(e.data); setCounts(e.counts); setStats(e.stats); };

    if (lastUser.current !== userName) {
      lastUser.current = userName;
      setCounts(EMPTY_COUNTS);
      setStats(EMPTY_STATS);
    }

    const cached = cache.current.get(key);
    const forceRefresh = forceArg || (!cached && Date.now() - changedAt.current < 120000);
    if (cached && !forceRefresh) {
      show(cached);
      setLoading(false);
      if (Date.now() - cached.checkedAt < RECHECK_AFTER_MS) return { success: true, data: cached.data };
    } else {
      if (!cached) setTickets([]);
      setLoading(true);
    }

    if (inFlight.current.has(key) && !forceRefresh) return { success: true, message: 'Request in progress' };

    const requestId = ++requestCounter.current;
    latestRequest.current.set(key, requestId);
    inFlight.current.add(key);
    const isLatest = () => latestRequest.current.get(key) === requestId;

    try {
      const res = await api.getTickets(userName, filterType, { version: cached?.version, force: forceRefresh });
      if (res && res.success && isLatest()) {
        if (res.unchanged) {
          if (cached) cached.checkedAt = Date.now();
        } else {
          const entry: CacheEntry = {
            data: res.data || [],
            counts: res.counts || EMPTY_COUNTS,
            stats: res.myStats || EMPTY_STATS,
            version: res.version || null,
            checkedAt: Date.now(),
          };
          cache.current.set(key, entry);
          if (activeKey.current === key) show(entry);
        }
      }
      return res;
    } catch (e) {
      return { success: false, data: [] };
    } finally {
      if (isLatest()) {
        inFlight.current.delete(key);
        if (activeKey.current === key) setLoading(false);
      }
    }
  }, []);

  const fetchDropdowns = async (forceRefresh = false) => {
    if (dropdowns.locations.length > 0 && !forceRefresh) {
      // Purani list turant dikhao, nayi list peeche se lao (sheet me naya naam/location ho to aa jaye)
      api.getDropdowns(true).then((res) => {
        if (res && res.success) setDropdowns({ locations: res.locations || [], pcs: res.pcs || [], solvers: res.solvers || [] });
      });
      return { success: true, ...dropdowns };
    }
    setLoadingDropdowns(true);
    try {
      const res = await api.getDropdowns(forceRefresh);
      if (res && res.success) {
        const payload = { locations: res.locations || [], pcs: res.pcs || [], solvers: res.solvers || [] };
        setDropdowns(payload);
        return { success: true, ...payload };
      }
      return res;
    } catch (e) { return { success: false }; } finally { setLoadingDropdowns(false); }
  };

  const clearCache = useCallback(() => { cache.current.clear(); changedAt.current = Date.now(); }, []);

  return (
    <TicketContext.Provider value={{ tickets, counts, stats, loading, dropdowns, loadingDropdowns, fetchTickets, fetchDropdowns, clearCache }}>
      {children}
    </TicketContext.Provider>
  );
}

export function useTickets() {
  const context = useContext(TicketContext);
  if (!context) throw new Error('Error using context');
  return context;
}