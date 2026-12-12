import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';

export interface MapMarkerPoint {
  id: string;
  label: string;
  sublabel?: string;
  lat: number;
  lng: number;
  color: string;
  kind: 'user' | 'responder' | 'centroid';
  trajectory?: Array<{ lat: number; lng: number }>;
}

export interface MapClusterRing {
  id: string;
  code: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  activeAlertCount: number;
}

interface LiveMapProps {
  markers: MapMarkerPoint[];
  clusters?: MapClusterRing[];
  heightClass?: string;
  offlineMode?: boolean;
}

export function LiveMap({
  markers,
  clusters = [],
  heightClass = 'h-72',
  offlineMode = false,
}: LiveMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const [tileError, setTileError] = useState(false);

  const center = useMemo<[number, number]>(() => {
    if (markers.length > 0) {
      return [markers[0].lat, markers[0].lng];
    }
    if (clusters.length > 0) {
      return [clusters[0].lat, clusters[0].lng];
    }
    return [15.3647, 75.124];
  }, [markers, clusters]);

  useEffect(() => {
    if (offlineMode || tileError || !containerRef.current) return;
    if (mapRef.current) return;

    const map = L.map(containerRef.current, {
      center,
      zoom: 16,
      zoomControl: true,
      attributionControl: false,
    });

    const tiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    });
    tiles.on('tileerror', () => {
      setTileError(true);
    });
    tiles.addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [offlineMode, tileError]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group || offlineMode || tileError) return;

    group.clearLayers();
    const boundsPoints: L.LatLngExpression[] = [];

    for (const c of clusters) {
      boundsPoints.push([c.lat, c.lng]);
      L.circle([c.lat, c.lng], {
        radius: c.radiusMeters,
        color: '#f59e0b',
        weight: 2,
        dashArray: '6 6',
        fillColor: '#f59e0b',
        fillOpacity: 0.1,
      })
        .bindPopup(
          `<strong>Incident ${c.code}</strong><br/>Active alerts: ${c.activeAlertCount}<br/>Radius: ${c.radiusMeters}m`
        )
        .addTo(group);

      const icon = L.divIcon({
        className: '',
        html: `<div style="background:#f59e0b;color:#090d16;font-weight:700;font-size:10px;padding:2px 6px;border-radius:9999px;border:2px solid #fff;white-space:nowrap;">${c.code} (${c.activeAlertCount})</div>`,
      });
      L.marker([c.lat, c.lng], { icon }).addTo(group);
    }

    for (const m of markers) {
      boundsPoints.push([m.lat, m.lng]);

      if (m.trajectory && m.trajectory.length > 1) {
        const latLngs = m.trajectory.map((p) => [p.lat, p.lng] as [number, number]);
        L.polyline(latLngs, {
          color: m.color,
          weight: 4,
          opacity: 0.85,
        }).addTo(group);
      }

      const badge =
        m.kind === 'responder'
          ? `R`
          : m.kind === 'centroid'
          ? `INC`
          : m.label.slice(0, 2).toUpperCase();

      const icon = L.divIcon({
        className: '',
        html: `<div style="display:flex;align-items:center;gap:4px;">
          <div style="width:26px;height:26px;border-radius:9999px;background:${m.color};color:#fff;font-weight:700;font-size:11px;display:flex;align-items:center;justify-content:center;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);">${badge}</div>
        </div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });

      L.marker([m.lat, m.lng], { icon })
        .bindPopup(
          `<strong>${m.label}</strong>${m.sublabel ? `<br/>${m.sublabel}` : ''}<br/>${m.lat.toFixed(5)}, ${m.lng.toFixed(5)}`
        )
        .addTo(group);
    }

    if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 16);
    } else if (boundsPoints.length > 1) {
      map.fitBounds(L.latLngBounds(boundsPoints), { padding: [36, 36], maxZoom: 17 });
    }
  }, [markers, clusters, offlineMode, tileError]);

  // Offline / Grid Fallback Map (renders cleanly when data drops or OSM tiles are blocked)
  if (offlineMode || tileError) {
    const allPoints = [
      ...markers.map((m) => ({ lat: m.lat, lng: m.lng })),
      ...clusters.map((c) => ({ lat: c.lat, lng: c.lng })),
    ];
    const minLat = allPoints.length ? Math.min(...allPoints.map((p) => p.lat)) - 0.002 : 15.361;
    const maxLat = allPoints.length ? Math.max(...allPoints.map((p) => p.lat)) + 0.002 : 15.369;
    const minLng = allPoints.length ? Math.min(...allPoints.map((p) => p.lng)) - 0.002 : 75.12;
    const maxLng = allPoints.length ? Math.max(...allPoints.map((p) => p.lng)) + 0.002 : 75.128;

    const toSvg = (lat: number, lng: number) => {
      const x = ((lng - minLng) / Math.max(0.0001, maxLng - minLng)) * 360 + 20;
      const y = (1 - (lat - minLat) / Math.max(0.0001, maxLat - minLat)) * 180 + 20;
      return { x, y };
    };

    return (
      <div className={`relative w-full ${heightClass} rounded-xl border border-slate-700 bg-slate-900 overflow-hidden`}>
        <div className="absolute top-2 left-2 z-10 rounded bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[11px] font-medium text-amber-300">
          Offline Tactical Grid {tileError ? '(Map Tiles Unavailable)' : '(Simulated Data Drop)'}
        </div>
        <svg viewBox="0 0 400 220" className="w-full h-full">
          {[40, 80, 120, 160, 200].map((y) => (
            <line key={`hy-${y}`} x1="0" y1={y} x2="400" y2={y} stroke="#1e293b" strokeWidth="1" />
          ))}
          {[60, 120, 180, 240, 300, 360].map((x) => (
            <line key={`vx-${x}`} x1={x} y1="0" x2={x} y2="220" stroke="#1e293b" strokeWidth="1" />
          ))}
          {clusters.map((c) => {
            const pt = toSvg(c.lat, c.lng);
            return (
              <g key={c.id}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={40}
                  fill="rgba(245,158,11,0.12)"
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  strokeWidth="1.5"
                />
                <text x={pt.x} y={pt.y - 44} textAnchor="middle" fill="#fbbf24" fontSize="10" fontWeight="bold">
                  {c.code} ({c.activeAlertCount})
                </text>
              </g>
            );
          })}
          {markers.map((m) => {
            const pt = toSvg(m.lat, m.lng);
            const pathPts =
              m.trajectory && m.trajectory.length > 1
                ? m.trajectory
                    .map((t) => {
                      const s = toSvg(t.lat, t.lng);
                      return `${s.x},${s.y}`;
                    })
                    .join(' ')
                : null;
            return (
              <g key={m.id}>
                {pathPts && (
                  <polyline fill="none" stroke={m.color} strokeWidth="2.5" points={pathPts} opacity="0.8" />
                )}
                <circle cx={pt.x} cy={pt.y} r="7" fill={m.color} stroke="#fff" strokeWidth="2" />
                <text x={pt.x} y={pt.y + 18} textAnchor="middle" fill="#e2e8f0" fontSize="10" fontWeight="600">
                  {m.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`w-full ${heightClass} rounded-xl border border-slate-700/80 overflow-hidden z-0`}
    />
  );
}
