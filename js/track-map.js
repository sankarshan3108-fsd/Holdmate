/* ==========================================================================
   HoldMate — track-map.js
   A small Leaflet map for pickup, drop-off and vehicle pins. Leaflet loads
   on first use from unpkg (allowed by the server's CSP); tiles come from
   Esri, which the CSP also allows.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});
  const CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  const JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  const HUB = [10.9965, 76.9667];
  let loading = null;

  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = CSS;
      link.crossOrigin = '';
      document.head.appendChild(link);
      const s = document.createElement('script');
      s.src = JS;
      s.crossOrigin = '';
      s.onload = () => resolve(window.L);
      s.onerror = () => { loading = null; reject(new Error('Map could not load')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  /**
   * HM.trackMap(el) -> Promise<{ show({ pickup, drop, vehicle }), moveVehicle(lat, lng), fleet(list) }>
   * pickup/drop/vehicle are { lat, lng, name? }.
   */
  HM.trackMap = async function trackMap(el) {
    const L = await loadLeaflet();
    const map = L.map(el, { zoomControl: true, scrollWheelZoom: false, attributionControl: true }).setView(HUB, 12);
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    L.tileLayer(ESRI + 'World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: 'Tiles &copy; Esri' }).addTo(map);
    const icon = (cls, size) => L.divIcon({ className: '', html: `<div class="pin ${cls}"></div>`, iconSize: [size, size] });
    let pick = null; let drop = null; let van = null; let line = null;
    let fleetLayer = null;

    function place(marker, pt, ic, title) {
      if (!pt || pt.lat == null) { if (marker) marker.remove(); return null; }
      if (marker) { marker.setLatLng([pt.lat, pt.lng]); return marker; }
      return L.marker([pt.lat, pt.lng], { icon: ic, title, keyboard: false }).addTo(map);
    }

    return {
      map,
      show({ pickup, drop: dropPt, vehicle } = {}) {
        pick = place(pick, pickup, icon('', 18), 'Pickup');
        drop = place(drop, dropPt, icon('pin--drop', 18), 'Drop-off');
        van = place(van, vehicle, icon('pin--van', 30), 'Vehicle');
        if (line) { line.remove(); line = null; }
        if (pickup && dropPt) line = L.polyline([[pickup.lat, pickup.lng], [dropPt.lat, dropPt.lng]], { color: '#0B2E29', weight: 3, dashArray: '6 8', opacity: 0.7 }).addTo(map);
        const pts = [pickup, dropPt, vehicle].filter((p) => p && p.lat != null).map((p) => [p.lat, p.lng]);
        if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
        else if (pts.length === 1) map.setView(pts[0], 14);
        setTimeout(() => map.invalidateSize(), 50);
      },
      moveVehicle(lat, lng) {
        van = place(van, { lat, lng }, icon('pin--van', 30), 'Vehicle');
      },
      /** Admin fleet view: one labelled marker per vehicle with a known position. */
      fleet(list) {
        if (fleetLayer) fleetLayer.remove();
        fleetLayer = L.layerGroup().addTo(map);
        const pts = [];
        (list || []).forEach((v) => {
          if (!v.location || v.location.lat == null) return;
          pts.push([v.location.lat, v.location.lng]);
          L.marker([v.location.lat, v.location.lng], { icon: icon('pin--van', 30), title: v.code })
            .bindTooltip(v.code, { permanent: true, direction: 'top', offset: [0, -14] })
            .addTo(fleetLayer);
        });
        if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 14 });
        setTimeout(() => map.invalidateSize(), 50);
      },
      resize() { map.invalidateSize(); }
    };
  };
})();
