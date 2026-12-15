(function () {
  'use strict';

  const canvas = document.getElementById('authParticles') || document.getElementById('pageParticles');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pointer = { x: 0, y: 0, active: false };
  const palette = [
    { r: 172, g: 255, b: 238 },
    { r: 255, g: 226, b: 168 },
    { r: 156, g: 232, b: 255 }
  ];

  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let pulses = [];
  let raf = 0;
  let time = 0;
  let isMobile = false;

  const rand = (min, max) => min + Math.random() * (max - min);

  function makeParticle() {
    const color = Math.random() < 0.16 ? palette[1] : (Math.random() < 0.14 ? palette[2] : palette[0]);
    const baseX = rand(-0.18, 0.18);
    const baseY = rand(-0.18, 0.18);
    return {
      x: rand(-16, width + 16),
      y: rand(-16, height + 16),
      vx: baseX,
      vy: baseY,
      bvx: baseX,
      bvy: baseY,
      r: rand(0.7, 1.9),
      alpha: rand(0.3, 0.82),
      phase: rand(0, Math.PI * 2),
      color
    };
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width || window.innerWidth);
    height = Math.max(1, rect.height || window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    isMobile = width < 720;
    const count = Math.max(
      isMobile ? 40 : 72,
      Math.min(isMobile ? 74 : 152, Math.round((width * height) / (isMobile ? 12000 : 10500)))
    );
    particles = Array.from({ length: count }, makeParticle);
    canvas.dataset.ready = '1';
    canvas.dataset.particles = String(count);
    if (reduceMotion) drawFrame();
  }

  function updateParticle(p, dt) {
    const dx = p.x - pointer.x;
    const dy = p.y - pointer.y;
    const distance2 = dx * dx + dy * dy;
    if (pointer.active && distance2 < 175 * 175 && distance2 > 0.5) {
      const distance = Math.sqrt(distance2);
      const force = (1 - distance / 175) * 0.055;
      p.vx += (dx / distance) * force;
      p.vy += (dy / distance) * force;
    }
    p.vx += (p.bvx - p.vx) * 0.012;
    p.vy += (p.bvy - p.vy) * 0.012;
    const speed = Math.hypot(p.vx, p.vy);
    if (speed > 1.5) {
      p.vx = (p.vx / speed) * 1.5;
      p.vy = (p.vy / speed) * 1.5;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.x < -24) p.x = width + 24;
    if (p.x > width + 24) p.x = -24;
    if (p.y < -24) p.y = height + 24;
    if (p.y > height + 24) p.y = -24;
  }

  function drawFrame() {
    ctx.clearRect(0, 0, width, height);

    if (pointer.active && !reduceMotion) {
      const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 190);
      glow.addColorStop(0, 'rgba(94, 234, 212, 0.10)');
      glow.addColorStop(0.55, 'rgba(45, 212, 191, 0.035)');
      glow.addColorStop(1, 'rgba(45, 212, 191, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, 190, 0, Math.PI * 2);
      ctx.fill();
    }

    const linkDistance = isMobile ? 102 : 142;
    for (let i = 0; i < particles.length; i += 1) {
      const a = particles[i];
      for (let j = i + 1; j < particles.length; j += 1) {
        const b = particles[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const distance2 = dx * dx + dy * dy;
        if (distance2 > linkDistance * linkDistance) continue;
        const distance = Math.sqrt(distance2);
        const alpha = (1 - distance / linkDistance) * (isMobile ? 0.22 : 0.3);
        ctx.strokeStyle = `rgba(112, 236, 214, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 0.55;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    if (pointer.active) {
      for (const p of particles) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (distance > 165) continue;
        const alpha = (1 - distance / 165) * 0.4;
        ctx.strokeStyle = `rgba(153, 246, 228, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.moveTo(pointer.x, pointer.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
    }

    for (const p of particles) {
      const twinkle = 0.7 + 0.3 * Math.sin(time * 0.0011 + p.phase);
      ctx.globalAlpha = p.alpha * twinkle;
      ctx.fillStyle = `rgb(${p.color.r}, ${p.color.g}, ${p.color.b})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (let i = pulses.length - 1; i >= 0; i -= 1) {
      const pulse = pulses[i];
      pulse.r += 2.2;
      pulse.alpha -= 0.014;
      if (pulse.alpha <= 0) {
        pulses.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = `rgba(153, 246, 228, ${pulse.alpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(pulse.x, pulse.y, pulse.r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function frame(timestamp) {
    if (!time) time = timestamp;
    const dt = Math.min(2.2, Math.max(0.35, (timestamp - time) / 16.67));
    time = timestamp;
    if (!reduceMotion) {
      for (const p of particles) updateParticle(p, dt);
      drawFrame();
      raf = window.requestAnimationFrame(frame);
    }
  }

  function start() {
    if (reduceMotion) {
      drawFrame();
      return;
    }
    if (raf) return;
    raf = window.requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
  }

  window.addEventListener('pointermove', (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
  }, { passive: true });

  window.addEventListener('pointerleave', () => { pointer.active = false; });
  window.addEventListener('blur', () => { pointer.active = false; });

  window.addEventListener('pointerdown', (event) => {
    if (event.target.closest && event.target.closest('.auth-card')) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
    pulses.push({ x: event.clientX, y: event.clientY, r: 6, alpha: 0.55 });
    for (const p of particles) {
      const dx = p.x - event.clientX;
      const dy = p.y - event.clientY;
      const distance = Math.hypot(dx, dy);
      if (distance > 0.8 && distance < 180) {
        const force = (1 - distance / 180) * 1.5;
        p.vx += (dx / distance) * force;
        p.vy += (dy / distance) * force;
      }
    }
  }, { passive: true });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resize();
      if (!reduceMotion) {
        stop();
        start();
      }
    }, 160);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  resize();
  start();
})();
