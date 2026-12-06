(() => {
  const header = document.getElementById('site-header');
  const nav = document.getElementById('main-nav');
  const hamburger = document.getElementById('hamburger');
  const navLinks = document.getElementById('nav-links');

  // Sticky header shadow
  const onScroll = () => {
    if (!header) return;
    header.classList.toggle('scrolled', window.scrollY > 10);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Mobile menu
  if (hamburger && nav && navLinks) {
    hamburger.addEventListener('click', () => {
      const open = hamburger.getAttribute('aria-expanded') === 'true';
      hamburger.setAttribute('aria-expanded', String(!open));
      hamburger.setAttribute('aria-label', open ? 'Open menu' : 'Close menu');
      nav.classList.toggle('menu-open', !open);
    });

    navLinks.querySelectorAll('a').forEach((a) => {
      a.addEventListener('click', () => {
        hamburger.setAttribute('aria-expanded', 'false');
        hamburger.setAttribute('aria-label', 'Open menu');
        nav.classList.remove('menu-open');
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && hamburger.getAttribute('aria-expanded') === 'true') {
        hamburger.click();
        hamburger.focus();
      }
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 860) {
        hamburger.setAttribute('aria-expanded', 'false');
        nav.classList.remove('menu-open');
      }
    });
  }

  // FAQ accordion
  const faqItems = Array.from(document.querySelectorAll('.faq-item'));
  faqItems.forEach((item) => {
    const btn = item.querySelector('.faq-q');
    const panel = item.querySelector('.faq-a');
    if (!btn || !panel) return;

    const setOpen = (open) => {
      btn.setAttribute('aria-expanded', String(open));
      item.classList.toggle('open', open);
      panel.style.maxHeight = open ? panel.scrollHeight + 'px' : '0px';
    };

    // initialize
    setOpen(item.classList.contains('open'));

    btn.addEventListener('click', () => {
      const isOpen = btn.getAttribute('aria-expanded') === 'true';
      faqItems.forEach((other) => {
        const b = other.querySelector('.faq-q');
        const p = other.querySelector('.faq-a');
        if (!b || !p) return;
        b.setAttribute('aria-expanded', 'false');
        other.classList.remove('open');
        p.style.maxHeight = '0px';
      });
      if (!isOpen) setOpen(true);
    });
  });

  // Recompute open FAQ height on resize
  window.addEventListener('resize', () => {
    document.querySelectorAll('.faq-item.open .faq-a').forEach((panel) => {
      panel.style.maxHeight = panel.scrollHeight + 'px';
    });
  });

  // Testimonials carousel
  const track = document.getElementById('testimonial-track');
  const slides = track ? Array.from(track.querySelectorAll('.testimonial-slide')) : [];
  const dots = Array.from(document.querySelectorAll('#carousel-dots button'));
  const prev = document.getElementById('prev-slide');
  const next = document.getElementById('next-slide');
  const viewport = document.getElementById('testimonial-viewport');
  let index = 0;

  const goTo = (i) => {
    if (!track || slides.length === 0) return;
    index = (i + slides.length) % slides.length;
    track.style.transform = `translateX(-${index * 100}%)`;
    dots.forEach((d, di) => {
      const selected = di === index;
      d.setAttribute('aria-selected', String(selected));
      d.setAttribute('tabindex', selected ? '0' : '-1');
    });
  };

  if (track && slides.length > 0) {
    goTo(0);
    if (prev) prev.addEventListener('click', () => goTo(index - 1));
    if (next) next.addEventListener('click', () => goTo(index + 1));
    dots.forEach((dot, i) => dot.addEventListener('click', () => goTo(i)));

    // Keyboard support on dots
    dots.forEach((dot, i) => {
      dot.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); goTo(i + 1); dots[index].focus(); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(i - 1); dots[index].focus(); }
      });
    });

    // Touch swipe
    let startX = 0;
    let dx = 0;
    if (viewport) {
      viewport.addEventListener('touchstart', (e) => { startX = e.touches[0].clientX; dx = 0; }, { passive: true });
      viewport.addEventListener('touchmove', (e) => { dx = e.touches[0].clientX - startX; }, { passive: true });
      viewport.addEventListener('touchend', () => {
        if (Math.abs(dx) > 45) goTo(index + (dx < 0 ? 1 : -1));
        dx = 0;
      });
    }
  }

  // Scroll reveal
  const revealEls = Array.from(document.querySelectorAll('.reveal'));
  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) {
    revealEls.forEach((el) => el.classList.add('visible'));
  } else if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('visible'));
  }
})();
