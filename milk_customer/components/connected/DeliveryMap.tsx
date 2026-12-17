import { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';

export type MapPin = {
  id: string;
  lat: number;
  lng: number;
  label: string;
  color: string;
};

type Props = {
  pins: MapPin[];
  /** Straight connectors drawn in order (store -> rider -> customer). */
  route?: { lat: number; lng: number }[];
  height?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * Dependency-free map: Leaflet (CDN) + OpenStreetMap tiles in a WebView.
 * No Google Maps key, no API secret in the app. Routing/ETA text comes
 * from the DairyDirect server (Ola Maps adapter, key stays server-side);
 * this component only draws pins provided by the caller.
 * Falls back gracefully when `pins` is empty (caller renders text instead).
 */
export default function DeliveryMap({ pins, route, height = 240, style, testID }: Props) {
  const ref = useRef<WebView>(null);
  const key = useMemo(
    () => pins.map((p) => `${p.id}:${p.lat},${p.lng}`).join('|') + `::${(route ?? []).map((p) => `${p.lat},${p.lng}`).join('|')}`,
    [pins, route],
  );
  const firstKey = useRef(key);

  useEffect(() => {
    if (firstKey.current === key) return;
    firstKey.current = key;
    ref.current?.postMessage(JSON.stringify({ type: 'update', pins, route: route ?? [] }));
  }, [key, pins, route]);

  const html = useMemo(
    () => `<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>html,body,#m{height:100%;margin:0;padding:0;background:#eef3ea}
.leaflet-container{font-family:sans-serif}
.pin{display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:11px;border:2px solid #fff;border-radius:50%;width:28px;height:28px;box-shadow:0 1px 4px rgba(0,0,0,.4)}</style></head>
<body><div id="m"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
var map=null, layers=[], line=null;
function draw(pins, route){
  if(!window.L){return;}
  if(!map){
    var first=pins[0]||{lat:17.385,lng:78.4867};
    map=L.map('m',{scrollWheelZoom:false,attributionControl:true}).setView([first.lat,first.lng],14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap contributors'}).addTo(map);
  }
  layers.forEach(function(m){map.removeLayer(m);}); layers=[];
  if(line){map.removeLayer(line); line=null;}
  var pts=[];
  pins.forEach(function(p){
    pts.push([p.lat,p.lng]);
    var icon=L.divIcon({className:'',html:'<div class="pin" style="background:'+p.color+'">'+p.label+'</div>',iconSize:[28,28],iconAnchor:[14,14]});
    layers.push(L.marker([p.lat,p.lng],{icon:icon}).addTo(map));
  });
  if(route&&route.length>1){
    line=L.polyline(route.map(function(p){return [p.lat,p.lng];}),{color:'#3d6d15',weight:4,opacity:0.85}).addTo(map);
  }
  if(pts.length===1){map.setView(pts[0],15);}
  else if(pts.length>1){map.fitBounds(pts,{padding:[36,36]});}
  setTimeout(function(){map.invalidateSize();},60);
}
window.updateMap=draw;
document.addEventListener('message',function(e){
  try{var d=JSON.parse(e.data); if(d.type==='update') draw(d.pins||[], d.route||[]);}catch(err){}
});
if(window.ReactNativeWebView&&window.ReactNativeWebView.addEventListener){
  window.addEventListener('message',function(e){
    try{var d=JSON.parse(e.data); if(d.type==='update') draw(d.pins||[], d.route||[]);}catch(err){}
  });
}
draw(${JSON.stringify(pins)}, ${JSON.stringify(route ?? [])});
</script></body></html>`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  if (pins.length === 0) return null;
  return (
    <View style={[styles.wrap, { height }, style]} testID={testID}>
      <WebView
        ref={ref}
        source={{ html }}
        style={styles.flex}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        scrollEnabled
        androidLayerType="hardware"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 16, overflow: 'hidden', backgroundColor: '#eef3ea' },
  flex: { flex: 1 },
});
