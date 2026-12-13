import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';

export interface MobileMapMarker {
  id: string;
  label: string;
  lat: number;
  lng: number;
  color: string;
  trajectory?: Array<{ lat: number; lng: number }>;
}

export interface MobileMapCluster {
  id: string;
  code: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  activeAlertCount: number;
}

interface MobileLeafletMapProps {
  markers: MobileMapMarker[];
  clusters?: MobileMapCluster[];
  height?: number;
  offlineMode?: boolean;
}

export function MobileLeafletMap({
  markers,
  clusters = [],
  height = 200,
  offlineMode = false,
}: MobileLeafletMapProps) {
  const html = useMemo(() => {
    const payload = JSON.stringify({ markers, clusters, offlineMode });
    return `<!doctype html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: #f1f5f9; color: #0f172a; font-family: -apple-system, sans-serif; }
  .fallback { padding: 14px; font-size: 12px; color: #334155; }
</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
(function() {
  const data = ${payload};
  const mapEl = document.getElementById('map');
  if (data.offlineMode || typeof L === 'undefined') {
    mapEl.innerHTML = '<div class="fallback"><strong>Offline Coordinate Mode</strong><br/>' +
      data.markers.map(m => m.label + ': ' + m.lat.toFixed(5) + ', ' + m.lng.toFixed(5)).join('<br/>') +
      '</div>';
    return;
  }
  const center = data.markers.length
    ? [data.markers[0].lat, data.markers[0].lng]
    : (data.clusters.length ? [data.clusters[0].lat, data.clusters[0].lng] : [15.3647, 75.1240]);
  const map = L.map('map', { zoomControl: false, attributionControl: false }).setView(center, 16);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19
  }).addTo(map);
  const bounds = [];

  for (const c of data.clusters) {
    bounds.push([c.lat, c.lng]);
    L.circle([c.lat, c.lng], {
      radius: c.radiusMeters || 350,
      color: '#ef4444',
      weight: 2,
      dashArray: '6 6',
      fillColor: '#ef4444',
      fillOpacity: 0.1
    }).addTo(map);
  }

  for (const m of data.markers) {
    bounds.push([m.lat, m.lng]);
    if (m.trajectory && m.trajectory.length > 1) {
      L.polyline(m.trajectory.map(t => [t.lat, t.lng]), { color: '#ef4444', weight: 4 }).addTo(map);
    }
    L.circleMarker([m.lat, m.lng], {
      radius: 8,
      color: '#ffffff',
      weight: 3,
      fillColor: m.color,
      fillOpacity: 1
    }).bindPopup('<b>' + m.label + '</b>').addTo(map);
  }

  if (bounds.length > 1) {
    map.fitBounds(L.latLngBounds(bounds), { padding: [26, 26], maxZoom: 17 });
  }
})();
</script>
</body>
</html>`;
  }, [markers, clusters, offlineMode]);

  return (
    <View style={[styles.container, { height }]}>
      <WebView
        originWhitelist={['*']}
        source={{ html, baseUrl: 'https://pulseguard.local/' }}
        userAgent="PulseGuard-SOS/1.0 (Android)"
        style={styles.webview}
        javaScriptEnabled
        domStorageEnabled
        mixedContentMode="always"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f1f5f9',
  },
  webview: {
    flex: 1,
    backgroundColor: '#f1f5f9',
  },
});
