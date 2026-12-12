'use client';

import { selectedCategories, encodeCategories } from '../../public/category-filter.mjs';

import dynamic from 'next/dynamic';
import StatewideDashboard from '@/components/StatewideDashboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ArrowDown, ArrowUpRight, BookmarkPlus, ChevronDown, Crosshair, Database, Download, ExternalLink, Filter, Link2, List, Map as MapIcon, Maximize2, Radio, RefreshCw, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { CJIC_SOURCE, CLEMIS_SOURCE, DATA_SOURCES, isCJIC, isRemoteSource, recordDate, type CJICManifest, type CJICMetric, type CJICResponse, type ComparisonMap, type CrimeSource, type Incident, type IncidentResponse, type RegionalFocus, type RemoteSource } from '@/lib/crime';
import { recordLocation, recordMatchesValue, recordValues } from '@/lib/record-filter';
import { fetchIncidentResults, fetchCategories, fetchIncidents, fetchIncidentYears } from '@/lib/arcgis-client';
import { fetchCJIC, fetchCJICManifest } from '@/lib/cjic-client';
import { downloadCSV, recordsCSV } from '@/lib/record-export';
import RecordList from '@/components/RecordList';
import LoadingSpinner from '@/components/LoadingSpinner';
import RecordTrend from '@/components/RecordTrend';
import { densityScaleMidpoint, reportingDensity, reportingDensityMaximum } from '@/lib/map-density';
import CJICComparison from '@/components/CJICComparison';
import { comparisonAreas, comparisonFeatures } from '@/lib/cjic-comparison';
import { fetchNewsCases, filterNewsCases, type NewsFile } from '@/lib/news-client';
import { enrichAndLinkIncidents } from '@/lib/incident-links.mjs';
import { isHomicideCategory, offenseColor, standardCategoryName, STANDARD_OFFENSES } from '@/lib/offense-taxonomy.mjs';
import { BUILT_IN_VIEWS, DEFAULT_VIEW, isRecentPeriod, parseViewParams, serializeViewParams } from '@/lib/view-state.mjs';

const CrimeMap = dynamic(() => import('@/components/CrimeMap'), { ssr: false });
const currentYear = new Date().getFullYear();
const agencyYears = Array.from({ length: currentYear - 2015 }, (_, index) => currentYear - index);
type RemoteState = { data: IncidentResponse | null; loading: boolean; error: string | null };
type RecordSort = 'newest' | 'oldest' | 'offense-asc' | 'offense-desc' | 'location-asc' | 'location-desc' | 'source-asc' | 'source-desc';
type FilterView = { sources: CrimeSource[]; period: string; category: string; races: string[]; search: string; regionalFocus: RegionalFocus; recordSort?: RecordSort; recordFilterField?: string; recordFilter?: string };
type WorkspaceView = 'map' | 'records' | 'insights' | 'compare' | 'michigan';
type SavedView = { id: string; name: string; view: FilterView };

const RECORD_FIELD_LABELS: Record<string, string> = {
  ESRI_OID: 'Record ID',
  OBJECTID: 'Record ID',
  offense_category: 'Offense category',
  offense_description: 'Offense description',
  incident_occurred_at: 'Incident date and time',
  neighborhood: 'Neighborhood',
  nearest_intersection: 'Nearest intersection',
  police_precinct: 'Police precinct',
  case_status: 'Case status',
  longitude: 'Longitude',
  latitude: 'Latitude',
  AGENCY: 'Reporting agency',
  CITY: 'City',
  CHARGEDESCRIPTION: 'Charge description',
  LOCATION: 'Reported location',
  FROM_DATE: 'Incident date and time',
  CRIME_DESC: 'Offense description',
};

function recordFieldLabel(field: string) {
  return RECORD_FIELD_LABELS[field] || field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function SelectAll({ checked, mixed, onChange, label }: { checked: boolean; mixed: boolean; onChange: () => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.indeterminate = mixed; }, [mixed]);
  return <label className="check-all"><input ref={input} type="checkbox" checked={checked} onChange={onChange} />{label}</label>;
}

export default function Home() {
  const [sources, setSources] = useState<CrimeSource[]>(DEFAULT_VIEW.sources as CrimeSource[]);
  const [regionalFocus, setRegionalFocus] = useState<RegionalFocus>(DEFAULT_VIEW.regionalFocus as RegionalFocus);
  const [period, setPeriod] = useState(DEFAULT_VIEW.period);
  const [category, setCategory] = useState(DEFAULT_VIEW.category);
  const [remoteCategories, setRemoteCategories] = useState<string[]>([]);
  const [remoteYears, setRemoteYears] = useState<number[]>([]);
  const [races, setRaces] = useState<string[]>(DEFAULT_VIEW.races);
  const [manifest, setManifest] = useState<CJICManifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [remote, setRemote] = useState<Partial<Record<RemoteSource, RemoteState>>>({});
  const [localResult, setLocal] = useState<CJICResponse | null>(null);
  const [localLoading, setLocalLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [newsFile, setNewsFile] = useState<NewsFile | null>(null);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedAreaKey, setSelectedAreaKey] = useState<string | null>(null);
  const [search, setSearch] = useState(DEFAULT_VIEW.search);
  const [debouncedSearch, setDebouncedSearch] = useState(DEFAULT_VIEW.search);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [locateSignal, setLocateSignal] = useState(0);
  const filtersRef = useRef<HTMLElement | null>(null);
  function closeFilters() { filtersRef.current?.hidePopover(); }
  const [publicRecordsOpen, setPublicRecordsOpen] = useState(true);
  const [localNewsOpen, setLocalNewsOpen] = useState(true);
  const [legendOpen, setLegendOpen] = useState(false);
  const [comparisonMode, setComparisonMode] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('map');
  const [recordFocusSignal, setRecordFocusSignal] = useState(0);
  const workspaceScroll = useRef<Record<WorkspaceView, number>>({ map: 0, records: 0, insights: 0, compare: 0, michigan: 0 });
  const [comparison, setComparison] = useState<ComparisonMap | null>(null);
  const [comparisonScope, setComparisonScope] = useState('all');
  const [recordSort, setRecordSort] = useState<RecordSort>(DEFAULT_VIEW.recordSort as RecordSort);
  const [recordFilterField, setRecordFilterField] = useState('any');
  const [recordFilter, setRecordFilter] = useState('');
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [isNamingView, setIsNamingView] = useState(false);
  const [savedViewName, setSavedViewName] = useState('');
  const [urlReady, setUrlReady] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 5000); return () => window.clearTimeout(timer); }, [notice]);
  const mapPanelRef = useRef<HTMLElement | null>(null);
  const sourceKey = sources.join('|');
  const raceKey = races.join('|');
  const isDetroitOnly = sources.length === 1 && sources[0] === 'detroit';
  const hasCJIC = sources.some(isCJIC);
  const hasRecentPeriod = isRecentPeriod(period);
  const cjicOutsidePeriod = hasCJIC && hasRecentPeriod;
  const activeSources = useMemo(() => cjicOutsidePeriod ? sources.filter((source) => !isCJIC(source)) : sources, [cjicOutsidePeriod, sources]);
  const local = cjicOutsidePeriod ? null : localResult;
  const hasAgency = sources.some(isRemoteSource);
  const viewKey = `${sourceKey}|${period}|${category}|${raceKey}|${debouncedSearch}|${recordFilterField}|${recordFilter}|${refresh}`;
  const activeView = useRef(viewKey);
  activeView.current = viewKey;
  const moreController = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem('infringe-saved-views') || '[]');
      if (Array.isArray(stored)) setSavedViews(stored.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && item.view && typeof item.view === 'object').map((item) => ({ id: item.id, name: item.name.slice(0, 60), view: parseViewParams(serializeViewParams(item.view), DATA_SOURCES.map((source) => source.id)) as FilterView })));
    } catch { /* Ignore malformed local preferences. */ }
    const params = new URLSearchParams(window.location.search);
    const parsed = parseViewParams(params, DATA_SOURCES.map((source) => source.id));
    if (parsed) applyView(parsed as FilterView);
    setUrlReady(true);
  }, []);

  useEffect(() => {
    if (!urlReady) return;
    const params = serializeViewParams({ sources, period, category, races, search: debouncedSearch, regionalFocus, recordSort, recordFilterField, recordFilter });
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }, [urlReady, sourceKey, period, category, raceKey, debouncedSearch, regionalFocus, recordSort, recordFilterField, recordFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (sources.length === 1 && sources[0] === 'clemis' && /^\d{4}$/.test(period) && Number(period) !== currentYear) setPeriod('all');
  }, [sourceKey, period]);

  useEffect(() => {
    const controller = new AbortController();
    setManifestError(null);
    fetchCJICManifest(controller.signal).then(setManifest).catch((cause) => {
      if (!controller.signal.aborted) setManifestError(cause instanceof Error ? cause.message : 'CJIC metadata unavailable');
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setRemoteCategories([]);
    setRemoteYears([]);
    const selected = sources.filter(isRemoteSource);
    Promise.allSettled(selected.map((source) => fetchCategories(source, controller.signal))).then((results) => {
      if (!controller.signal.aborted) setRemoteCategories([...new Set(results.flatMap((result) => result.status === 'fulfilled' ? result.value : []))].sort());
    });
    Promise.allSettled(selected.map((source) => fetchIncidentYears(source, controller.signal))).then((results) => {
      if (!controller.signal.aborted) setRemoteYears([...new Set(results.flatMap((result) => result.status === 'fulfilled' ? result.value : []))].sort((a, b) => b - a));
    });
    return () => controller.abort();
  }, [sourceKey]);

  useEffect(() => {
    if (!sources.includes('news')) { setNewsFile(null); setNewsError(null); return; }
    const controller = new AbortController();
    setNewsError(null);
    fetchNewsCases(controller.signal).then((file) => { if (!controller.signal.aborted) setNewsFile(file); })
      .catch((cause) => { if (!controller.signal.aborted) setNewsError(cause instanceof Error ? cause.message : 'News case file unavailable'); });
    return () => controller.abort();
  }, [sourceKey, refresh]);

  useEffect(() => {
    if (comparisonMode || !hasRecentPeriod) return;
    const timer = window.setInterval(() => setRefresh((value) => value + 1), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [period, comparisonMode]);

  useEffect(() => {
    const controller = new AbortController();
    const selected = races.length ? [] : sources.filter(isRemoteSource);
    setRemote(Object.fromEntries(selected.map((source) => [source, { data: null, loading: true, error: null }])));
    for (const source of selected) {
      fetchIncidentResults(source, period, category, debouncedSearch, controller.signal, (data) => {
        if (!controller.signal.aborted) setRemote((state) => ({ ...state, [source]: { data, loading: data.total === null || data.nextOffset < data.total, error: null } }));
      }).then((data) => {
        if (!controller.signal.aborted) setRemote((state) => ({ ...state, [source]: { data, loading: false, error: null } }));
      }).catch((cause) => {
        if (!controller.signal.aborted) setRemote((state) => ({ ...state, [source]: { data: null, loading: false, error: cause instanceof Error ? cause.message : 'Source unavailable' } }));
      });
    }
    return () => controller.abort();
  }, [sourceKey, period, category, raceKey, debouncedSearch, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    const selected = activeSources.filter(isCJIC);
    setLocal(null);
    setLocalError(null);
    setLocalLoading(selected.length > 0);
    if (selected.length) fetchCJIC({ sources: selected, period, category, races, search: debouncedSearch, recordFilterField, recordFilterValue: recordFilter, limit: isHomicideCategory(category) ? 100_000 : undefined }, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setLocal(data); })
      .catch((cause) => { if (!controller.signal.aborted) setLocalError(cause instanceof Error ? cause.message : 'CJIC data unavailable'); })
      .finally(() => { if (!controller.signal.aborted) setLocalLoading(false); });
    return () => controller.abort();
  }, [sourceKey, period, category, raceKey, debouncedSearch, recordFilterField, recordFilter, refresh]);

  useEffect(() => {
    setSelectedId(null);
    setSelectedAreaKey(null);
    moreController.current?.abort();
    setLoadingMore(false);
  }, [viewKey]);
  useEffect(() => () => moreController.current?.abort(), []);


  const categories = useMemo(() => [...new Set([
    ...remoteCategories,
    ...sources.filter(isCJIC).flatMap((source) => manifest?.sources[source].categories || []),
    ...(sources.includes('news') ? [...(newsFile?.cases || []), ...(newsFile?.articles || [])].map((item) => item.category) : []),
  ])].sort(), [remoteCategories, sourceKey, manifest, newsFile]);
  const years = useMemo(() => [...new Set([
    ...agencyYears,
    ...remoteYears,
    ...(newsFile?.cases.map((item) => Number(item.incidentDate.slice(0, 4))) || []),
    ...(newsFile?.articles.map((item) => new Date(item.publishedAt).getUTCFullYear()) || []),
    ...Object.values(manifest?.sources || {}).flatMap((source) => source.chunks.map((chunk) => chunk.year)),
  ])].filter((year) => Number.isInteger(year) && year <= currentYear).sort((a, b) => b - a), [remoteYears, newsFile, manifest]);
  const latestCJICYear = years.find((year) => sources.some((source) =>
    isCJIC(source) && manifest?.sources[source].chunks.some((chunk) => chunk.year === year),
  ));
  const yearAvailable = (year: number) => sources.some((source) => {
    if (source === 'clemis') return year === currentYear;
    if (source === 'detroit') return (year >= 2016 && year <= currentYear) || remoteYears.includes(year);
    if (source === 'news') return newsFile?.cases.some((item) => Number(item.incidentDate.slice(0, 4)) === year)
      || newsFile?.articles.some((item) => new Date(item.publishedAt).getUTCFullYear() === year) || false;
    return manifest?.sources[source].chunks.some((chunk) => chunk.year === year) || false;
  });
  const remoteIncidents = useMemo(() => Object.values(remote).flatMap((state) => state?.data?.incidents || []), [remote]);
  const visibleRemote = remoteIncidents;
  const newsIncidents = useMemo(() => sources.includes('news') ? filterNewsCases(newsFile, period, category, races, debouncedSearch) : [], [newsFile, sourceKey, period, category, raceKey, debouncedSearch]);
  const sortedIncidents = useMemo<Incident[]>(() => {
    const recordTime = (occurredAt: number | null, year: number | undefined) => occurredAt ?? Date.UTC(year || 0, 0, 1);
    const text = (value: string) => value.toLocaleLowerCase();
    return (enrichAndLinkIncidents([...visibleRemote, ...newsIncidents, ...(local?.incidents || [])]) as Incident[]).sort((a, b) => {
      const aLocation = recordLocation(a);
      const bLocation = recordLocation(b);
      const aSource = DATA_SOURCES.find((source) => source.id === a.source)?.label || a.source;
      const bSource = DATA_SOURCES.find((source) => source.id === b.source)?.label || b.source;
      let result: number;
      switch (recordSort) {
        case 'oldest': result = recordTime(a.occurredAt, a.year) - recordTime(b.occurredAt, b.year); break;
        case 'offense-asc': result = text(a.category).localeCompare(text(b.category)); break;
        case 'offense-desc': result = text(b.category).localeCompare(text(a.category)); break;
        case 'location-asc': result = text(aLocation).localeCompare(text(bLocation)); break;
        case 'location-desc': result = text(bLocation).localeCompare(text(aLocation)); break;
        case 'source-asc': result = text(aSource).localeCompare(text(bSource)); break;
        case 'source-desc': result = text(bSource).localeCompare(text(aSource)); break;
        default: result = recordTime(b.occurredAt, b.year) - recordTime(a.occurredAt, a.year);
      }
      return result || a.id.localeCompare(b.id);
    });
  }, [visibleRemote, newsIncidents, local, recordSort]);
  const recordFilterFields = useMemo(() => [...new Set([...sortedIncidents.flatMap((record) => Object.keys(record.fields)), ...(recordFilterField.startsWith('field:') ? [recordFilterField.slice(6)] : [])])].sort((a, b) => recordFieldLabel(a).localeCompare(recordFieldLabel(b))), [sortedIncidents, recordFilterField]);
  const recordFilterValues = useMemo(() => {
    if (recordFilterField === 'offense') return [...STANDARD_OFFENSES.map((entry) => entry.id), 'Other']
      .sort((a, b) => a.localeCompare(b));
    const values = new Set<string>();
    if (recordFilter) values.add(recordFilter);
    for (const record of sortedIncidents) {
      const candidates = recordValues(record, recordFilterField);
      candidates.forEach((value) => {
        const text = String(value ?? '').trim();
        if (text) values.add(text);
      });
    }
    const options = [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return options;
  }, [sortedIncidents, recordFilterField, recordFilter]);
  const incidents = useMemo(() => {
    return recordFilter ? sortedIncidents.filter((record) => recordMatchesValue(record, recordFilterField, recordFilter)) : sortedIncidents;
  }, [sortedIncidents, recordFilterField, recordFilter]);
  const loading = (!cjicOutsidePeriod && localLoading) || (sources.includes('news') && !newsFile && !newsError) || Object.values(remote).some((state) => state?.loading);
  const remoteHasMore = Object.values(remote).some((state) => state?.data && (state.data.total === null ? state.data.incidents.length > 0 : state.data.nextOffset < state.data.total));
  const localHasMore = local !== null && local.nextOffset < local.total;
  const total = (local?.total || 0) + newsIncidents.length + Object.values(remote).reduce((sum, state) => sum + (state?.data?.total || 0), 0);
  const loadedCount = sortedIncidents.length;
  const errors = [...Object.entries(remote).flatMap(([source, state]) => state?.error ? [`${DATA_SOURCES.find((entry) => entry.id === source)?.label}: ${state.error}`] : []), ...(!cjicOutsidePeriod && localError ? [`CJIC: ${localError}`] : []), ...(newsError ? [`News cases: ${newsError}`] : [])];
  const selected = sortedIncidents.find((item) => item.id === selectedId) ?? null;
  const relatedRecords = selected?.relatedIncidentIds?.map((id) => sortedIncidents.find((item) => item.id === id)).filter((item) => item !== undefined) || [];
  const selectedArea = local?.areas.find((area) => area.key === selectedAreaKey) ?? null;
  const effectiveMetric: CJICMetric = sources.includes('cjic-crime') ? 'crime' : 'victims';
  const maximumDensity = reportingDensityMaximum(local?.areas || [], effectiveMetric);
  const mapAreas = useMemo(() => comparisonMode ? comparison ? comparisonAreas(comparison.a, comparison.b).map((entry) => entry.area) : [] : local?.areas || [], [comparisonMode, comparison, local]);
  const comparisonEntries = useMemo(() => comparison ? comparisonFeatures(comparison) : [], [comparison]);
  const comparisonMaximum = Math.max(0, ...comparisonEntries.filter((entry) => entry.area.precision === 'reporting-area').map((entry) => Math.abs(entry.value ?? 0)));
  const hasComparableAreas = comparisonEntries.some((entry) => entry.area.precision === 'reporting-area' && entry.a && entry.b);
  const countyOnlyRows = (local?.areas || []).filter((area) => area.precision === 'county').reduce((sum, area) => sum + area.crime + area.victims, 0);
  const densityLabel = (density: number) => density.toLocaleString('en-US', { maximumFractionDigits: 1 });
  const fetchedAt = [local?.fetchedAt, ...Object.values(remote).map((state) => state?.data?.fetchedAt)].filter((value): value is string => !!value).sort().at(-1);
  const loadMore = useCallback(async () => {
    if (loadingMore || loading) return;
    const requestedView = activeView.current;
    const controller = new AbortController();
    moreController.current = controller;
    setLoadingMore(true);
    const tasks: Promise<void>[] = [];
    if (local && local.nextOffset < local.total) tasks.push(fetchCJIC({ sources: sources.filter(isCJIC), period, category, races, search: debouncedSearch, recordFilterField, recordFilterValue: recordFilter, offset: local.nextOffset }, controller.signal).then((data) => {
      if (!controller.signal.aborted && activeView.current === requestedView) setLocal((previous) => previous ? { ...data, incidents: [...previous.incidents, ...data.incidents] } : data);
    }).catch((cause) => { if (!controller.signal.aborted && activeView.current === requestedView) setLocalError(cause instanceof Error ? cause.message : 'Could not load CJIC records'); }));
    for (const [name, state] of Object.entries(remote)) {
      const data = state?.data;
      if (!data || (data.total !== null && data.nextOffset >= data.total)) continue;
      const source = name as RemoteSource;
      tasks.push(fetchIncidents(source, period, category, debouncedSearch, data.nextOffset, controller.signal, data.total, true, Date.parse(data.fetchedAt)).then((next) => {
        if (controller.signal.aborted || activeView.current !== requestedView) return;
        setRemote((previous) => {
          const previousData = previous[source]?.data;
          if (!previousData) return previous;
          const ids = new Set(previousData.incidents.map((item) => item.id));
          return { ...previous, [source]: { loading: false, error: null, data: { ...next, total: next.nextOffset === data.nextOffset ? data.nextOffset : next.total, incidents: [...previousData.incidents, ...next.incidents.filter((item) => !ids.has(item.id))] } } };
        });
      }).catch((cause) => {
        if (!controller.signal.aborted && activeView.current === requestedView) setRemote((previous) => ({ ...previous, [source]: { ...previous[source]!, error: cause instanceof Error ? cause.message : 'Could not load more records' } }));
      }));
    }
    await Promise.allSettled(tasks);
    if (!controller.signal.aborted && activeView.current === requestedView) setLoadingMore(false);
  }, [loadingMore, loading, local, remote, sourceKey, period, category, raceKey, debouncedSearch, recordFilterField, recordFilter]);

  function currentView(): FilterView {
    return { sources, period, category, races, search, regionalFocus, recordSort, recordFilterField, recordFilter };
  }
  function applyView(view: FilterView) {
    const allowedSources = new Set(DATA_SOURCES.map((source) => source.id));
    const allowedSorts: RecordSort[] = ['newest', 'oldest', 'offense-asc', 'offense-desc', 'location-asc', 'location-desc', 'source-asc', 'source-desc'];
    const nextSources = (view.sources || []).filter((source): source is CrimeSource => allowedSources.has(source));
    setSources(nextSources);
    setPeriod(view.period || DEFAULT_VIEW.period);
    setCategory(view.category || DEFAULT_VIEW.category);
    setRaces(view.races || DEFAULT_VIEW.races);
    setSearch(view.search || DEFAULT_VIEW.search);
    setDebouncedSearch(view.search || DEFAULT_VIEW.search);
    setRegionalFocus(['both', 'oakland', 'macomb', 'michigan'].includes(view.regionalFocus) ? view.regionalFocus : DEFAULT_VIEW.regionalFocus as RegionalFocus);
    setRecordSort(view.recordSort && allowedSorts.includes(view.recordSort) ? view.recordSort : 'newest');
    setRecordFilterField(view.recordFilterField || 'any');
    setRecordFilter(view.recordFilter || '');
  }
  function saveCurrentView() {
    const name = savedViewName.trim();
    if (!name) return;
    const next = [...savedViews, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: name.slice(0, 60), view: currentView() }];
    setSavedViews(next);
    try { window.localStorage.setItem('infringe-saved-views', JSON.stringify(next)); } catch { setNotice('Browser storage is unavailable; this change will last for this session.'); }
    setSavedViewName('');
    setIsNamingView(false);
  }
  async function copyViewLink() {
    const link = new URL(window.location.href);
    link.search = serializeViewParams(currentView()).toString();
    try { await navigator.clipboard.writeText(link.href); setNotice('View link copied.'); } catch { setNotice('Copy is unavailable. You can copy this view from the address bar.'); }
  }
  function exportLoadedRecords() { downloadCSV('infringe-loaded-records.csv', recordsCSV(incidents)); setNotice(`Exported ${incidents.length.toLocaleString()} loaded records using the current filters.`); }
  function deleteSavedView(id: string) {
    const next = savedViews.filter((view) => view.id !== id);
    setSavedViews(next);
    try { window.localStorage.setItem('infringe-saved-views', JSON.stringify(next)); } catch { setNotice('Browser storage is unavailable; this change will last for this session.'); }
  }

  function changeSources(next: CrimeSource[]) {
    setSources(next);
    // Standardized categories are deliberately shared by every source. Keep
    // them selected while switching coverage; raw source labels are not
    // portable and still need to be cleared.
    if (category) setCategory(encodeCategories(selectedCategories(category).filter((item) => standardCategoryName(item))));
    if (next.length === 1 && next[0] === 'detroit') setRegionalFocus('both');
    if (!next.some(isCJIC)) setRaces([]);
    if (next.length === 1 && next[0] === 'clemis' && /^\d{4}$/.test(period) && Number(period) !== currentYear) {
      setPeriod('all');
    }
  }
  function toggleSource(source: CrimeSource) {
    changeSources(DATA_SOURCES.filter((entry) => sources.includes(entry.id) !== (entry.id === source)).map((entry) => entry.id));
  }
  function showWorkspace(view: WorkspaceView) {
    const main = document.getElementById('main-workspace');
    workspaceScroll.current[workspaceView] = main?.scrollTop || 0;
    setWorkspaceView(view);
    closeFilters();
    requestAnimationFrame(() => main?.scrollTo({ top: view === 'map' ? 0 : workspaceScroll.current[view], behavior: 'instant' }));
  }
  function selectRecord(id: string) {
    setSelectedAreaKey(null);
    setSelectedId(id);
    setRecordFocusSignal((value) => value + 1);
    showWorkspace('map');
    requestAnimationFrame(() => mapPanelRef.current?.focus({ preventScroll: true }));
  }
  function changeWorkspaceView(view: WorkspaceView) {
    if (view === 'compare') {
      if (comparisonMode) showWorkspace('compare'); else openComparison();
      return;
    }
    setComparisonMode(false);
    setComparison(null);
    showWorkspace(view);
  }
  function selectArea(key: string) { setSelectedId(null); setSelectedAreaKey(key); }
  const previousWorkspace = useRef<WorkspaceView>('map');
  function openComparison() {
    previousWorkspace.current = workspaceView;
    showWorkspace('compare');
    setComparisonScope(selectedAreaKey || 'all'); setSelectedId(null); setSelectedAreaKey(null); setComparison(null); setComparisonMode(true); setLegendOpen(true); closeFilters();
  }
  const activeFilterCount = Number(sources.length !== DEFAULT_VIEW.sources.length || DEFAULT_VIEW.sources.some((source) => !sources.includes(source as CrimeSource))) + Number(period !== DEFAULT_VIEW.period) + Number(Boolean(category)) + Number(races.length > 0) + Number(Boolean(debouncedSearch)) + Number(Boolean(recordFilter));
  const sourceStatus = (source: CrimeSource) => {
    if (!sources.includes(source)) return '';
    if (!isCJIC(source) && races.length) return 'No race field';
    if (source === 'news') return newsError ? 'Unavailable' : newsFile ? `${newsIncidents.length.toLocaleString()} matching / ${(newsFile.cases.length + newsFile.articles.length).toLocaleString()} available` : 'Loading...';
    if (isCJIC(source) && cjicOutsidePeriod) return 'Available by year';
    if (isCJIC(source)) return localLoading ? 'Loading...' : localError ? 'Unavailable' : `${(local?.sourceCounts[source] || 0).toLocaleString()} rows`;
    const state = remote[source];
    if (state?.error) return 'Unavailable';
    if (state?.loading && state.data) return `${state.data.incidents.length.toLocaleString()} / ${(state.data.total ?? state.data.incidents.length).toLocaleString()} loading`;
    return state?.loading ? 'Loading...' : `${(state?.data?.total || 0).toLocaleString()} rows`;
  };

  const periodLabel = period === 'all' ? 'All years' : period === '24h' ? 'Past 24 hours' : period === '7d' ? 'Past 7 days' : period === '30d' ? 'Past 30 days' : period;
  const workspaceTitle = workspaceView === 'michigan' ? 'Crime across Michigan' : workspaceView === 'records' ? 'Explore the records' : workspaceView === 'insights' ? 'See the bigger picture' : workspaceView === 'compare' ? 'Compare places & years' : comparisonMode ? 'Comparison map' : 'Explore Metro Detroit';
  const workspaceDescription = workspaceView === 'michigan' ? 'Official Michigan State Police crime reporting.' : workspaceView === 'records' ? 'Select a record to go straight to its location on the map.' : workspaceView === 'insights' ? 'Activity, offenses, and demographics for your selected data.' : workspaceView === 'compare' ? 'Compare two CJIC cohorts with independent place, year, and offense filters.' : 'Public records and local reporting, connected on one map.';

  return <div className={`shell view-${workspaceView} ${comparisonMode ? 'comparing' : ''}`}>
    <a className="skip-link" href="#main-workspace">Skip to workspace</a>
    <header className="topbar">
      <a className="brand" href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/`} aria-label="Infringe home"><span className="brand-mark" aria-hidden="true">◆</span><div><strong>INFRINGE</strong><small>METRO DETROIT CRIME ATLAS</small></div></a>
      <div className="topbar-center"><span className="pulse" /> PUBLIC DATA &amp; NEWS <span className="topbar-divider">/</span> METRO DETROIT, MICHIGAN</div>
      <div className="topbar-actions"><span className="clock-label">{fetchedAt ? `FETCHED ${new Date(fetchedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : newsFile ? `REVIEWED ${newsFile.updatedAt}` : 'AWAITING DATA'}</span><button className="icon-button shared-filter-toggle" type="button" title="Filters" aria-label="Filters" aria-haspopup="dialog" popoverTarget="data-filters"><Filter size={16} aria-hidden="true" /><span>Filters</span>{activeFilterCount > 0 && <span className="filter-state-count" aria-label={`${activeFilterCount} active filters`}>{activeFilterCount}</span>}</button><button className="icon-button" title="Refresh data" aria-label="Refresh data" onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={16} /></button></div>
    </header>

    {notice && <div className="app-notice" role="status">{notice}<button type="button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={14} /></button></div>}
    <nav className="workspace-nav" aria-label="Workspace navigation">
      {([{ id: 'map', label: 'Map', icon: MapIcon }, { id: 'records', label: 'Records', icon: List }, { id: 'insights', label: 'Insights', icon: Activity }, { id: 'compare', label: 'Compare', icon: Database }, { id: 'michigan', label: 'Michigan', icon: MapIcon }] as const).map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-current={workspaceView === id ? 'page' : undefined} onClick={() => changeWorkspaceView(id)}><Icon size={19} aria-hidden="true" /><span>{label}</span></button>)}
    </nav>
    <aside ref={filtersRef} className="sidebar shared-filter-popup" id="data-filters" popover="auto" role="dialog" aria-labelledby="shared-filter-title">
      <div className="side-heading shared-filter-heading"><div><span id="shared-filter-title">{comparisonMode ? 'Map settings' : 'Filter your data'}</span><small>Changes update the map, insights, and records</small></div><button type="button" popoverTarget="data-filters" popoverTargetAction="hide" aria-label="Close filters"><X size={18} /></button></div>
      <div className="filter-body">{comparisonMode ? <section className="filter-section comparison-sidebar"><div className="section-label">CJIC COMPARISON</div><p>Choose two cohorts in the Compare panel. Each cohort has its own place, year, offense and victim-race filters.</p><p>Counts include every matching crime and victim row in the downloaded snapshot. Agency records are separate from this comparison.</p><label className="field-label focus-label" htmlFor="compare-focus">Map focus</label><select id="compare-focus" value={regionalFocus} onChange={(event) => setRegionalFocus(event.target.value as RegionalFocus)}><option value="both">Oakland + Macomb</option><option value="oakland">Oakland County</option><option value="macomb">Macomb County</option></select><p className="field-note">Snapshot: 2021 through June 30, 2026. Map colors show reporting areas; locations within them are unknown.</p><a className="small-link" href={CJIC_SOURCE} target="_blank" rel="noreferrer">Michigan CJIC source <ArrowUpRight size={13} /></a></section> : <>
      <section className="filter-section"><label className="section-label" htmlFor="period">Time period</label><select id="period" aria-label="Reporting period" value={period} onChange={(event) => setPeriod(event.target.value)}>
        <option value="all">All available years</option><option value="24h">Past 24 hours</option><option value="7d">Past 7 days</option><option value="30d">Past 30 days</option><optgroup label="By year">{years.map((year) => <option value={year} key={year} disabled={!yearAvailable(year)}>{year}{yearAvailable(year) ? '' : ' — unavailable'}</option>)}</optgroup>
      </select></section>

      <section className="filter-section"><span className="section-label">Offense</span><details className="offense-selector"><summary aria-label="Crime categories">{!category ? 'All categories' : selectedCategories(category).length === 1 ? standardCategoryName(category) || category : selectedCategories(category).length + ' categories selected'}<ChevronDown size={16} aria-hidden="true" /></summary><div className="offense-options">
        <label><input type="checkbox" checked={!category} onChange={() => setCategory('')} />All categories</label>
        {STANDARD_OFFENSES.map((entry) => {
          const value = 'standard:' + entry.id;
          return <label key={value}><input type="checkbox" checked={selectedCategories(category).includes(value)} onChange={(event) => setCategory(encodeCategories(event.target.checked ? [...selectedCategories(category), value] : selectedCategories(category).filter((item) => item !== value)))} />{entry.id === 'Homicide' ? 'Homicide / murder' : entry.id}</label>;
        })}
        <div className="offense-options-heading">Original source labels</div>
        {categories.map((value) => <label key={value}><input type="checkbox" checked={selectedCategories(category).includes(value)} onChange={(event) => setCategory(encodeCategories(event.target.checked ? [...selectedCategories(category), value] : selectedCategories(category).filter((item) => item !== value)))} />{value}</label>)}
      </div></details></section>

      <section className="filter-section data-source-section"><div className="section-label">Data sources</div><p className="field-note section-intro">Choose one or more sources to explore.</p>
        <fieldset className="checkbox-group data-source-group"><legend className="sr-only">Data sources</legend><SelectAll label="All data sources" checked={sources.length === DATA_SOURCES.length} mixed={sources.length > 0 && sources.length < DATA_SOURCES.length} onChange={() => changeSources(sources.length === DATA_SOURCES.length ? [] : DATA_SOURCES.map((entry) => entry.id))} />
          <div className="source-disclosure">
            <button type="button" className="source-disclosure-toggle" aria-expanded={publicRecordsOpen} aria-controls="public-record-sources" onClick={() => setPublicRecordsOpen((open) => !open)}><span>Public records</span><small>{sources.filter((source) => source !== 'news').length} selected</small><ChevronDown size={14} /></button>
            {publicRecordsOpen && <div className="source-disclosure-body" id="public-record-sources">{DATA_SOURCES.filter((entry) => entry.id !== 'news').map((entry) => <label className="source-option" key={entry.id}><input type="checkbox" checked={sources.includes(entry.id)} onChange={() => toggleSource(entry.id)} /><span className="source-option-body"><strong><i style={{ background: entry.color }} />{entry.label}</strong><small>{entry.coverage}</small>{sources.includes(entry.id) && <small className="source-status">{sourceStatus(entry.id)}</small>}</span></label>)}</div>}
          </div>
          <div className="source-disclosure news-source-disclosure">
            <button type="button" className="source-disclosure-toggle" aria-expanded={localNewsOpen} aria-controls="local-news-sources" onClick={() => setLocalNewsOpen((open) => !open)}><span>Local news</span><small>{sources.includes('news') ? '1 selected' : 'None selected'}</small><ChevronDown size={14} /></button>
            {localNewsOpen && <div className="source-disclosure-body" id="local-news-sources">{DATA_SOURCES.filter((entry) => entry.id === 'news').map((entry) => <label className="source-option" key={entry.id}><input type="checkbox" checked={sources.includes(entry.id)} onChange={() => toggleSource(entry.id)} /><span className="source-option-body"><strong><i style={{ background: entry.color }} />{entry.label}</strong><small>{entry.coverage}</small>{sources.includes(entry.id) && <small className="source-status">{sourceStatus(entry.id)}</small>}</span></label>)}</div>}
          </div>
        </fieldset>
        <label className="field-label focus-label" htmlFor="regional-focus">Map focus</label><select id="regional-focus" value={regionalFocus} disabled={isDetroitOnly} onChange={(event) => setRegionalFocus(event.target.value as RegionalFocus)}><option value="both">Metro Detroit</option><option value="michigan">All Michigan</option><option value="oakland">Oakland County</option><option value="macomb">Macomb County</option></select>
      </section>

      <details className="filter-section race-filters"><summary>Victim race</summary><div className="filter-disclosure-content"><p className="field-note">{hasCJIC ? 'Filters reported victim race in CJIC data. Other sources have no race field.' : 'Select a CJIC data source to filter reported victim race.'}</p><fieldset className="checkbox-group" disabled={!hasCJIC || !manifest}><legend className="field-label">Reported victim race</legend>
        <SelectAll label="All races" checked={races.length === 0} mixed={races.some((race) => race !== '__none__')} onChange={() => setRaces(races.length === 0 ? ['__none__'] : [])} />
        {(manifest?.races || []).map((race) => <label className="race-option" key={race}><input type="checkbox" checked={races.length === 0 || races.includes(race)} onChange={() => {
          const current = races.length ? races.filter((race) => race !== '__none__') : manifest!.races;
          const next = current.includes(race) ? current.filter((value) => value !== race) : [...current, race];
          setRaces(next.length === manifest!.races.length ? [] : next.length ? next : ['__none__']);
        }} /><span>{race}</span></label>)}
      </fieldset>{manifestError && <p className="source-warning">{manifestError}</p>}</div></details>

      <details className="filter-section shared-record-filters"><summary>Advanced record filters</summary><div className="filter-disclosure-content"><label className="field-label" htmlFor="shared-search">Search all records</label><input id="shared-search" type="search" value={search} placeholder="Search all source records…" onChange={(event) => setSearch(event.target.value)} /><label className="field-label" htmlFor="shared-record-field">Record field</label><select id="shared-record-field" value={recordFilterField} onChange={(event) => { setRecordFilterField(event.target.value); setRecordFilter(''); }}><option value="any">Any record detail</option><option value="offense">Offense</option><option value="location">Location</option><option value="source">Source</option>{recordFilterFields.map((name) => <option value={`field:${name}`} key={name}>{recordFieldLabel(name)}</option>)}</select><label className="field-label" htmlFor="shared-record-value">Record value</label><select id="shared-record-value" value={recordFilter} disabled={!recordFilterValues.length} onChange={(event) => setRecordFilter(event.target.value)}><option value="">All values</option>{recordFilterValues.map((value) => <option key={value} value={value}>{value}</option>)}</select></div></details>

      <details className="filter-section view-presets"><summary>Saved &amp; quick views</summary><div className="filter-disclosure-content"><button type="button" className="copy-view-link" onClick={copyViewLink}><Link2 size={13} />Copy view link</button><select id="view-preset" aria-label="Preset" defaultValue="" onChange={(event) => { const preset = BUILT_IN_VIEWS.find((view) => view.id === event.target.value); if (preset) applyView(preset.view as FilterView); event.currentTarget.value = ''; }}><option value="">Choose a preset…</option>{BUILT_IN_VIEWS.map((view) => <option value={view.id} key={view.id}>{view.name}</option>)}</select>{isNamingView ? <form className="save-view-form" onSubmit={(event) => { event.preventDefault(); saveCurrentView(); }}><label className="field-label" htmlFor="saved-view-name">View name</label><input id="saved-view-name" value={savedViewName} maxLength={60} autoFocus placeholder="Detroit homicide archive" onChange={(event) => setSavedViewName(event.target.value)} /><div><button type="submit" disabled={!savedViewName.trim()}><BookmarkPlus size={12} />Save</button><button type="button" onClick={() => { setSavedViewName(''); setIsNamingView(false); }}>Cancel</button></div></form> : <button type="button" className="save-view-button" onClick={() => setIsNamingView(true)}><BookmarkPlus size={13} />Save current view</button>}{savedViews.length > 0 && <div className="saved-views" aria-label="Saved views">{savedViews.map((view) => <div key={view.id}><button type="button" onClick={() => applyView(view.view)}>{view.name}</button><button type="button" aria-label={`Delete saved view ${view.name}`} onClick={() => deleteSavedView(view.id)}><Trash2 size={12} /></button></div>)}</div>}</div></details>
      <details className="sidebar-bottom"><summary>About data coverage</summary><div className="filter-disclosure-content"><div className="coverage-active"><span className="pulse" />{sources.length} SOURCES SELECTED</div><a href={CJIC_SOURCE} target="_blank" rel="noreferrer">Michigan CJIC dashboard <ArrowUpRight size={13} /></a><a href={CLEMIS_SOURCE} target="_blank" rel="noreferrer">CLEMIS public crime search <ArrowUpRight size={13} /></a><p>Agency datasets can overlap. Crime rows and victim rows are distinct records, not a combined count of unique crimes.</p></div></details>
      </>}
      </div><div className="shared-filter-footer">{!comparisonMode && <button type="button" onClick={() => applyView(DEFAULT_VIEW as FilterView)}>Reset filters</button>}<button type="button" popoverTarget="data-filters" popoverTargetAction="hide">View results</button></div>
    </aside>

    <main className="main" id="main-workspace" tabIndex={-1}>
      <div className="workspace-heading"><div>{comparisonMode && <button type="button" className="comparison-exit" onClick={() => changeWorkspaceView(previousWorkspace.current)}><ArrowLeft size={16} aria-hidden="true" />Exit comparison</button>}<span className="workspace-eyebrow">METRO DETROIT CRIME ATLAS</span><h1>{workspaceTitle}</h1><p>{workspaceDescription}</p></div><div className="workspace-heading-actions">{comparisonMode && <button type="button" className="secondary-button comparison-map-switch" onClick={() => showWorkspace(workspaceView === 'map' ? 'compare' : 'map')}><MapIcon size={16} />{workspaceView === 'map' ? 'Back to comparison' : 'View comparison map'}</button>}<button type="button" className="secondary-button share-workspace" onClick={copyViewLink}><Link2 size={16} />Share view</button></div></div>
      {workspaceView === 'michigan' && <section className="statewide-dashboard" aria-label="Michigan State Police statewide data">
        <div className="statewide-source-note"><p>Choose <strong>Live Data</strong> in the MSP dashboard for the latest preliminary statewide release. MSP refreshes it nightly and publishes new incident quarters quarterly.</p><p>The current Live release covers January 2021 through September 2026. These controls apply to the statewide dashboard.</p><a href={CJIC_SOURCE} target="_blank" rel="noreferrer">Open MSP dashboard<ExternalLink size={14} /></a></div>
        <StatewideDashboard />
      </section>}
      {!comparisonMode && <div className="explore-toolbar"><label className="workspace-search"><Search size={19} aria-hidden="true" /><span className="sr-only">Search all source records</span><input type="search" placeholder="Search a place, offense, or record…" value={search} onChange={(event) => setSearch(event.target.value)} />{search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X size={17} /></button>}</label><button type="button" className="toolbar-filter-button" popoverTarget="data-filters" aria-haspopup="dialog"><Filter size={17} /><span>Filters</span>{activeFilterCount > 0 && <b>{activeFilterCount}</b>}</button></div>}
      {!comparisonMode && <div className="active-filter-bar" aria-label="Current filters"><button type="button" className="filter-chip" popoverTarget="data-filters"><Database size={14} />{sources.length === 1 ? DATA_SOURCES.find((entry) => entry.id === sources[0])?.shortLabel : `${sources.length} sources`}<ChevronDown size={14} /></button><button type="button" className="filter-chip" popoverTarget="data-filters">{periodLabel}<ChevronDown size={14} /></button>{selectedCategories(category).map((offense) => <button key={offense} type="button" className="filter-chip removable" onClick={() => setCategory(encodeCategories(selectedCategories(category).filter((item) => item !== offense)))} aria-label={`Clear offense filter: ${standardCategoryName(offense) || offense}`}>{standardCategoryName(offense) || offense}<X size={13} /></button>)}{races.length > 0 && <button type="button" className="filter-chip removable" aria-label="Clear victim race filter" onClick={() => setRaces([])}>Victim race<X size={13} /></button>}{recordFilter && <button type="button" className="filter-chip removable" aria-label={`Clear record filter: ${recordFilter}`} onClick={() => setRecordFilter('')}>{recordFilter}<X size={13} /></button>}{activeFilterCount > 0 && <button type="button" className="clear-filters" onClick={() => applyView(DEFAULT_VIEW as FilterView)}>Reset all</button>}<span className="results-summary" role="status">{loading ? 'Updating records…' : `${total.toLocaleString()} matching source entries`}</span></div>}
      {!comparisonMode && workspaceView === 'map' && debouncedSearch.trim() && (
        <div className="map-search-results" aria-live="polite">
          {incidents.length > 0 ? (
            <button type="button" className="secondary-button" onClick={() => showWorkspace('records')}>
              <List size={16} />View matching records ({incidents.length.toLocaleString()})
            </button>
          ) : loading ? 'Searching selected sources…' : errors.length ? 'Search results may be incomplete.' : (
            <>
              <span>No matches for “{debouncedSearch}” with these filters.</span>
              {period !== 'all' && <button type="button" className="secondary-button" onClick={() => setPeriod('all')}>Search all years</button>}
            </>
          )}
        </div>
      )}
      {!comparisonMode && errors.length > 0 && <div className="source-status-banner" role="status"><details><summary><ShieldAlert size={16} />Some source data is unavailable</summary><div>{errors.map((error) => <p key={error}>{error}</p>)}</div></details><button type="button" aria-label="Retry unavailable sources" onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={16} /></button></div>}
        {!comparisonMode && cjicOutsidePeriod && <div className="period-coverage-note">
          <p role="status">Michigan CJIC records are grouped by year. The current date range excludes them.</p>
          <button type="button" onClick={() => setPeriod(latestCJICYear ? String(latestCJICYear) : 'all')}>
            {latestCJICYear ? `View ${latestCJICYear} data` : 'View all years'}
          </button>
        </div>}
      <div className={`stats-row${comparisonMode ? '' : ' trend-row'}`}>
        {comparisonMode ? (['a', 'b'] as const).flatMap((side) => (['crime', 'victims'] as const).map((metric) => <div className="stat" key={`${side}-${metric}`}><small>{side.toUpperCase()} · {metric === 'crime' ? 'CRIME ROWS' : 'VICTIM ROWS'}</small><strong>{comparison ? (comparison[side].sourceCounts[metric === 'crime' ? 'cjic-crime' : 'cjic-victim'] || 0).toLocaleString() : '...'}</strong><span>{comparison?.[side === 'a' ? 'aLabel' : 'bLabel'] || 'Preparing comparison'}</span></div>)) : <RecordTrend onPeriodSelect={setPeriod} onOffenseSelect={setCategory} onUseVictims={() => { changeSources(['cjic-victim']); if (hasRecentPeriod) setPeriod('all'); }} sources={activeSources} period={period} category={category} races={races} search={debouncedSearch} refresh={refresh} field={recordFilterField} value={recordFilter} newsFile={newsFile} newsError={newsError} />}
      </div>
      <div className="workspace"><section id="incident-map" className={`map-panel${selected && !comparisonMode ? ' has-record-preview' : ''}`} ref={mapPanelRef} tabIndex={-1} aria-label="Incident map"><CrimeMap recordFocusSignal={recordFocusSignal} incidents={comparisonMode ? [] : incidents} selectedId={selectedId} selectedAreaKey={selectedAreaKey} onSelect={selectRecord} resetSignal={resetSignal} locateSignal={locateSignal} sources={comparisonMode ? ['cjic-crime', 'cjic-victim'] : activeSources} areas={mapAreas} onSelectArea={selectArea} regionalFocus={regionalFocus} metric={effectiveMetric} comparison={comparisonMode ? comparison : null} /><div className="map-topline"><span><Activity size={13} />{comparisonMode ? 'CJIC COMPARISON' : regionalFocus === 'oakland' ? 'OAKLAND COUNTY' : regionalFocus === 'macomb' ? 'MACOMB COUNTY' : 'METRO DETROIT'}</span><div className="map-view-actions"><button className="reset-view" title="Reset map view" aria-label="Reset map view" onClick={() => setResetSignal((value) => value + 1)}><Maximize2 size={14} /></button><button className="reset-view" title="Center map on my location" aria-label="Center map on my location" onClick={() => setLocateSignal((value) => value + 1)}><Crosshair size={14} /></button></div></div>
        {selected && !comparisonMode && <article className="map-record-preview" aria-label="Selected public record"><div className="map-record-preview-head"><span>{DATA_SOURCES.find((entry) => entry.id === selected.source)?.shortLabel || 'PUBLIC RECORD'}</span><button type="button" aria-label="Close selected record" onClick={() => setSelectedId(null)}><X size={15} /></button></div><strong>{selected.description}</strong><p>{recordLocation(selected) || 'Location unavailable'} · {recordDate(selected)}</p>{!selected.areaKey && (selected.longitude === null || selected.latitude === null) && <p className="unmapped-record-note">This source does not provide a map location.</p>}<details className="map-record-details" key={selected.id}><summary>Record details</summary><p><strong>Standard offense:</strong> {selected.standardOffense || 'Other'} · Original label: {selected.category}</p>{isCJIC(selected.source) && <p>{selected.locationPrecision === 'county' ? 'County-only location.' : 'City / township reporting area.'} Exact incident coordinates are absent from the CSV.</p>}{selected.source === 'cjic-crime' && <p>Linked victim races: {selected.victimRaces?.join(', ') || 'No linked victim record'}</p>}{relatedRecords.length > 0 && <div className="related-records"><strong><Link2 size={13} />Likely same incident</strong><p>Date and location evidence links these source entries; totals remain separate.</p>{relatedRecords.map((record) => <button type="button" key={record.id} onClick={() => selectRecord(record.id)}>{DATA_SOURCES.find((source) => source.id === record.source)?.shortLabel} · {record.description}</button>)}</div>}<dl className="record-fields" aria-label="Record details">{Object.entries(selected.fields).map(([field, value]) => <div key={field}><dt>{recordFieldLabel(field)}</dt><dd>{value === '' || value === null ? <span className="missing-value">Not reported</span> : String(value)}</dd></div>)}</dl><button type="button" className="small-link record-export-link" onClick={() => downloadCSV(`infringe-${selected.id}.csv`, recordsCSV([selected]))}><Download size={13} />Export this record</button>{selected?.source === 'news' && <div className="news-citations"><strong>Original reporting</strong><p>{selected.recordKind === 'publisher-rss-article' ? 'Official publisher-feed metadata. The displayed date is publication time; incident facts and location have not been individually reviewed.' : 'One case may have several articles. The map marker is approximate; see the location note above.'}</p>{selected.sourceArticles?.map((article) => <a href={article.url} key={article.url} target="_blank" rel="noreferrer">{article.outlet} report <ExternalLink size={12} /></a>)}</div>}</details></article>}
        {comparisonMode && comparison && <div className="comparison-map-summary"><span><i className="cohort-dot a" />A · {comparison.aLabel}</span><span><i className="cohort-dot b" />B · {comparison.bLabel}</span></div>}
        {legendOpen && <div className="heat-legend" aria-label="Map legend">
          <div className="heat-legend-content">
            {comparisonMode ? !comparison ? <small className="geography-note">Calculating comparison…</small> : comparison.view === 'change' && !hasComparableAreas ? <>
              <div className="heat-legend-heading"><span>COHORT PLACES</span></div>
              <div className="cohort-key"><span><i className="cohort-dot a" />A only</span><span><i className="cohort-dot b" />B only</span></div>
              <small className="geography-note">Different places have no shared map baseline. Compare crime and victim totals in the data panel. County-only locations use dashed outlines.</small>
            </> : <>
              <div className="heat-legend-heading"><span>{comparison.view === 'change' ? 'B − A' : comparison.view === 'a' ? 'COHORT A' : 'COHORT B'} · {comparison.metric === 'victims' ? 'VICTIM' : 'CRIME'} ROWS{comparison.density ? ' / SQ KM' : ''}</span><b>LOG SCALE</b></div>
              <div className={`heat-legend-scale ${comparison.view === 'change' ? 'comparison-scale' : ''}`} />
              <div className="heat-legend-labels"><span>{comparison.view === 'change' && comparisonMaximum > 0 ? `−${densityLabel(comparisonMaximum)}` : '0'}</span><span>{comparison.view === 'change' ? '0' : densityLabel(densityScaleMidpoint(comparisonMaximum))}</span><span>{densityLabel(comparisonMaximum)}</span></div>
              <small className="geography-note">{comparison.view === 'change' ? 'Blue: lower in B. Amber: higher in B. A-only / B-only places use cohort colors, not a calculated change.' : 'Color shows matching rows in this cohort.'} Gray: zero / no comparable data. County-only locations use dashed outlines.</small>
            </> : <>
              {hasAgency && <div><div className="heat-legend-heading"><span>AGENCY INCIDENTS</span><b>RELATIVE</b></div><div className="heat-legend-scale" /><div className="heat-legend-labels"><span>LOW</span><span>MODERATE</span><span>HIGH</span></div></div>}
              {sources.includes('news') && <small className="geography-note"><i className="news-legend-dot" /> Orange circles: reviewed news cases at approximate reported intersections. These are excluded from agency heat and may overlap police records.</small>}
              {hasCJIC && !cjicOutsidePeriod && <div className={hasAgency ? 'area-legend' : ''}><div className="heat-legend-heading"><span>CJIC {effectiveMetric === 'crime' ? 'CRIME' : 'VICTIM'} ROWS / SQ KM</span><b>LOG SCALE</b></div><div className="heat-legend-scale" /><div className="heat-legend-labels"><span>0</span><span>{densityLabel(densityScaleMidpoint(maximumDensity))}</span><span>{densityLabel(maximumDensity)}</span></div><small className="geography-note">Gray: no matching rows. Reporting boundaries, not incident points. {countyOnlyRows.toLocaleString()} county-only rows excluded from municipal heat.</small></div>}
            </>}
          </div>
        </div>}
        {!comparisonMode && <div className="map-bottomline"><button className="map-legend-control" type="button" aria-expanded={legendOpen} aria-label={legendOpen ? 'Hide map legend' : 'Show map legend'} onClick={() => setLegendOpen((open) => !open)}><i className="map-dot" />{loading ? 'Loading records…' : legendOpen ? 'Hide map legend' : 'Map legend'}<ChevronDown size={14} aria-hidden="true" /></button></div>}

      </section>

      <section className="records-panel" id="public-records">{comparisonMode ? <div className="comparison-view" id="comparison-view" aria-label="CJIC comparison">{manifest ? <CJICComparison manifest={manifest} initialScope={comparisonScope} onMapChange={setComparison} onSelectArea={selectArea} selectedAreaKey={selectedAreaKey} /> : <div className="list-message loading-message" role="status">{!manifestError && <LoadingSpinner />}<span>{manifestError || 'Loading CJIC metadata…'}</span></div>}</div> : <div className="records-view" id="records-view" aria-label="Source records"><div className="records-header"><div><small>SOURCE ENTRIES</small><h2>Source records</h2></div><div className="records-actions"><button className="record-export-button" type="button" title="Export loaded records" aria-label="Export loaded records" disabled={!incidents.length} onClick={exportLoadedRecords}><Download size={14} /></button><span className="record-count" aria-label={`${incidents.length} visible loaded records`}>{incidents.length.toLocaleString()} loaded</span><select aria-label="Sort public records" value={recordSort} onChange={(event) => setRecordSort(event.target.value as RecordSort)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="offense-asc">Offense: A–Z</option><option value="offense-desc">Offense: Z–A</option><option value="location-asc">Location: A–Z</option><option value="location-desc">Location: Z–A</option><option value="source-asc">Source: A–Z</option><option value="source-desc">Source: Z–A</option></select></div></div><div className="search-box"><Search size={15} /><input aria-label="Search all matching records" placeholder="Search all source records..." value={search} onChange={(event) => setSearch(event.target.value)} /></div><details className="record-filter-disclosure"><summary>Filter by a record field{recordFilter ? ' · Active' : ''}</summary><div className="record-filter"><select aria-label="Choose a public-record field to filter" value={recordFilterField} onChange={(event) => { setRecordFilterField(event.target.value); setRecordFilter(''); }}><option value="any">Any record detail</option><option value="offense">Offense</option><option value="location">Location</option><option value="source">Source</option>{recordFilterFields.length > 0 && <optgroup label="Source fields">{recordFilterFields.map((field) => <option value={`field:${field}`} key={field}>{recordFieldLabel(field)}</option>)}</optgroup>}</select><select aria-label="Choose a public-record value to filter" value={recordFilter} onChange={(event) => setRecordFilter(event.target.value)} disabled={recordFilterValues.length === 0}><option value="">All values</option>{recordFilterValues.map((value) => <option value={value} key={value}>{value}</option>)}</select></div></details>
        {selectedArea && <div className="selected-card"><div className="selected-eyebrow">CJIC REPORTING AREA<button className="icon-button" aria-label="Close area details" title="Close area details" onClick={() => setSelectedAreaKey(null)}><X size={13} /></button></div><strong>{selectedArea.city}, {selectedArea.county}</strong><p>{sources.includes('cjic-crime') ? `${selectedArea.crime.toLocaleString()} crime rows` : 'Crime source not selected'} / {sources.includes('cjic-victim') ? `${selectedArea.victims.toLocaleString()} victim rows` : 'Victim source not selected'}</p><p>{selectedArea.geographyLabel}</p><p>{selectedArea.precision === 'county' ? `No verified municipal boundary. Original reporting labels: ${selectedArea.reportingLabels.join(', ')}. These rows do not contribute to municipal heat.` : `${densityLabel(reportingDensity(selectedArea, effectiveMetric)!)} ${effectiveMetric === 'crime' ? 'crime' : 'victim'} rows per sq km / ${densityLabel(selectedArea.areaKm2)} sq km. Locations within the boundary are unknown.`}</p><dl className="record-fields">{Object.entries(selectedArea.races).map(([race, count]) => <div key={race}><dt>{race}</dt><dd>{count.toLocaleString()}</dd></div>)}</dl><p>{sources.includes('cjic-victim') ? 'Race counts represent matching victim rows.' : 'Race counts represent crime rows with linked victims; a row can have multiple victim races.'}</p><button className="compare-area-button" onClick={openComparison}>Compare this reporting area</button></div>}
        <RecordList loading={loading} incidents={incidents} selectedId={selectedId} onSelect={selectRecord} message={incidents.length ? undefined : loading ? 'Loading selected public records...' : !sources.length ? 'No data sources selected.' : cjicOutsidePeriod && !activeSources.length ? 'Choose a year to view CJIC records.' : sources.length === 1 && sources[0] === 'news' && newsFile ? `No news entries match this period. ${(newsFile.cases.length + newsFile.articles.length).toLocaleString()} reviewed incidents and publisher articles are available under their supported periods.` : races.includes('__none__') ? 'No races selected.' : 'No records match the selected filters.'} />
        {!loading && !incidents.length && <div className="empty-results-actions"><button type="button" className="secondary-button" popoverTarget="data-filters"><Filter size={16} />Adjust filters</button><button type="button" className="secondary-button" onClick={() => applyView(DEFAULT_VIEW as FilterView)}>Reset filters</button></div>}
        {!loading && (remoteHasMore || localHasMore) && <button className="load-more" disabled={loadingMore} onClick={loadMore}>{loadingMore ? <><LoadingSpinner size={16} />Loading...</> : <>Load more source records ({Math.max(0, total - loadedCount).toLocaleString()} not loaded) <ArrowDown size={14} /></>}</button>}
        </div>}
      </section></div>

      <footer className="source-strip"><div><Database size={16} /><span><strong>{comparisonMode ? 'CJIC crime + victim comparison' : sources.map((source) => DATA_SOURCES.find((entry) => entry.id === source)?.label).join(' + ') || 'No selected sources'}.</strong> Agency heat uses published points. CJIC heat uses reporting-boundary row density. Reviewed news incidents and unreviewed publisher-feed articles are labeled separately.</span></div><div className="source-links">{DATA_SOURCES.filter((entry) => comparisonMode ? isCJIC(entry.id) : sources.includes(entry.id)).flatMap((entry) => entry.id === 'news' ? [<a href="https://www.wxyz.com/about-us/rss" target="_blank" rel="noreferrer" key="news-wxyz">WXYZ<ExternalLink size={12} /></a>, <a href="https://www.clickondetroit.com/rss/" target="_blank" rel="noreferrer" key="news-wdiv">WDIV<ExternalLink size={12} /></a>] : [<a href={entry.url} target="_blank" rel="noreferrer" key={entry.id}>{entry.shortLabel}<ExternalLink size={12} /></a>])}</div></footer>
    </main>
    <div className="resource-bar"><span><Radio size={15} /> OTHER LIVE SOURCES</span><a href="https://metrodetroitscanner.com/watch" target="_blank" rel="noreferrer">Public scanner <ArrowUpRight size={13} /></a><a href="https://www.broadcastify.com/listen/ctid/1276" target="_blank" rel="noreferrer">Macomb County feeds <ArrowUpRight size={13} /></a><span className="resource-note">Dispatch traffic is unverified and is not plotted as crime.</span></div>
  </div>;
}
