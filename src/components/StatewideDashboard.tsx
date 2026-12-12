'use client';

import { useEffect, useRef } from 'react';

export default function StatewideDashboard() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!container.current) return;
    const viz = document.createElement('tableau-viz');
    viz.setAttribute('src', 'https://msptableaupublic.state.mi.us/t/CTAPPublic/views/PublicCrimeDashboard/LandingPage/9db62fca-c60d-49ed-a7a4-c1bdbc4fdfff/ac25baa9-1191-4899-a565-425b79dd67ba');
    viz.setAttribute('width', '100%');
    viz.setAttribute('height', '1300');
    viz.setAttribute('hide-tabs', '');
    viz.setAttribute('toolbar', 'bottom');
    container.current.appendChild(viz);

    if (!document.getElementById('msp-tableau-api')) {
      const script = document.createElement('script');
      script.id = 'msp-tableau-api';
      script.type = 'module';
      script.src = 'https://msptableaupublic.state.mi.us/javascripts/api/tableau.embedding.3.latest.min.js';
      document.head.appendChild(script);
    }
    return () => viz.remove();
  }, []);

  return <div ref={container} className="statewide-visualization" aria-label="Official MSP crime dashboard" />;
}
