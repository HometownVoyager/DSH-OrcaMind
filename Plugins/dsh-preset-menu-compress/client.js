/*
 * Compact preset menu — static Client plugin for the web shell.
 *
 * Decorates the shipped new-session preset menu in place: it visually hides
 * the description spans inside the official menu and shows the full text in a
 * theme-aware side card on hover or keyboard focus. The official seat, its
 * data source, selection behavior, and refusal handling are left untouched.
 * If the expected DOM is not present, nothing is changed.
 */
window.__ModuleLoader__.load((() => {
  const CSS = `
.pmc-desc {
  position: absolute !important;
  width: 1px !important;
  height: 1px !important;
  padding: 0 !important;
  margin: -1px !important;
  overflow: hidden !important;
  clip: rect(0 0 0 0) !important;
  clip-path: inset(50%) !important;
  white-space: nowrap !important;
  border: 0 !important;
}
.pmc-detail {
  position: fixed;
  z-index: 1300;
  box-sizing: border-box;
  width: 300px;
  max-width: calc(100vw - 16px);
  border: 1px solid var(--dsw-alias-border-l1, #8a8f98);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2329);
}
.pmc-detail-scroll {
  box-sizing: border-box;
  max-height: 360px;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px 14px;
  border-radius: inherit;
}
.pmc-detail[hidden] { display: none; }
.pmc-arrow {
  position: absolute;
  width: 0;
  height: 0;
  border: 9px solid transparent;
  pointer-events: none;
  z-index: 2;
}
.pmc-detail[data-side='left'] .pmc-arrow {
  left: -18px;
  top: calc(var(--pmc-arrow-top, 50%) - 9px);
  border-right-color: var(--dsw-alias-label-secondary, #5f6672);
}
.pmc-detail[data-side='right'] .pmc-arrow {
  right: -18px;
  top: calc(var(--pmc-arrow-top, 50%) - 9px);
  border-left-color: var(--dsw-alias-label-secondary, #5f6672);
}
.pmc-detail[data-side='above'] .pmc-arrow {
  bottom: -18px;
  left: calc(var(--pmc-arrow-left, 50%) - 9px);
  border-top-color: var(--dsw-alias-label-secondary, #5f6672);
}
.pmc-detail[data-side='below'] .pmc-arrow {
  top: -18px;
  left: calc(var(--pmc-arrow-left, 50%) - 9px);
  border-bottom-color: var(--dsw-alias-label-secondary, #5f6672);
}
.pmc-detail-title {
  margin: 0 0 6px;
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #1f2329);
}
.pmc-detail-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary, #5f6672);
  overflow-wrap: anywhere;
}
@media (max-width: 560px) { .pmc-detail { display: none; } }
`

  const ROW_SELECTOR = 'button[role="menuitem"]'
  const DATA_ATTR = 'data-pmc-desc'
  const DETAIL_GAP = 4
  const EDGE = 8
  // Generous grace: the card must survive slow or diagonal transit across the
  // gap between menu and card, not just a fast straight move.
  const LEAVE_GRACE_MS = 1000

  // Old WebViews can throw on an unsupported pseudo-class; detect once so the
  // hover handler never raises a SyntaxError. Degradation keeps pointer hover.
  const FOCUS_VISIBLE_SUPPORTED = (() => {
    try {
      document.createElement('div').matches(':focus-visible')
      return true
    } catch {
      return false
    }
  })()

  return {
    id: '@local/dsh-preset-menu-compress',
    factory() {
      const state = {
        menu: null,
        rows: [],
        card: null,
        active: null,
        observer: null,
        menuObserver: null,
        frame: 0,
        leaveTimer: null,
      }

      /** Defer hiding so the pointer can cross the gap between menu and card. */
      function cancelLeave() {
        if (state.leaveTimer !== null) { clearTimeout(state.leaveTimer); state.leaveTimer = null }
      }

      function scheduleLeave() {
        cancelLeave()
        state.leaveTimer = setTimeout(() => { state.leaveTimer = null; setActive(null) }, LEAVE_GRACE_MS)
      }

      /** Name and description are the two span children of the row's single label span. */
      function labelPair(row) {
        for (const span of row.querySelectorAll('span')) {
          const children = Array.from(span.children)
          if (children.length === 2 && children[0].tagName === 'SPAN' && children[1].tagName === 'SPAN') {
            return { name: children[0], desc: children[1] }
          }
        }
        return null
      }

      /**
       * The preset list is a portaled Menu: its root wrapper carries the CSS
       * anchor name that the list's `position-anchor` points to, and its
       * trigger is a titled button whose visible label is the selected preset
       * name (also a row name). The other menus with two-span labels use
       * wrapper-span anchors with untitled triggers and no matching row label.
       */
      function presetAnchor(menu) {
        const anchorName = (menu.style.getPropertyValue('position-anchor') ?? '').trim()
        if (anchorName === '' || !anchorName.startsWith('--dsh-menu-trigger-')) return null
        const rows = Array.from(menu.querySelectorAll(ROW_SELECTOR))
        for (const wrapper of document.querySelectorAll('[style*="anchor-name"]')) {
          if ((wrapper.style.getPropertyValue('anchor-name') ?? '').trim() !== anchorName) continue
          const button = wrapper.querySelector('button[title][aria-haspopup="menu"]')
          if (button === null) continue
          const label = button.querySelector('span')
          if (label === null) continue
          const labelText = (label.textContent ?? '').trim()
          if (labelText === '') continue
          const match = rows.find(row => {
            const pair = labelPair(row)
            return pair !== null && (pair.name.textContent ?? '').trim() === labelText
          })
          if (match !== undefined) return button
        }
        return null
      }

      function isPresetMenu(menu) {
        if (!(menu instanceof HTMLElement)) return false
        if (menu.getAttribute('role') !== 'menu') return false
        const rows = menu.querySelectorAll(ROW_SELECTOR)
        if (rows.length === 0) return false
        for (const row of rows) if (labelPair(row) === null) return false
        return presetAnchor(menu) !== null
      }

      function hideRow(row) {
        const pair = labelPair(row)
        if (pair === null || !(pair.desc instanceof HTMLElement)) return false
        const text = (pair.desc.textContent ?? '').trim()
        if (text === '') return false
        if (!pair.desc.hasAttribute(DATA_ATTR)) pair.desc.setAttribute(DATA_ATTR, text)
        // Keep the description in the accessibility tree (it is part of the
        // button's accessible name); remove it only from visual layout.
        pair.desc.classList.add('pmc-desc')
        return true
      }

      function restoreRow(row) {
        const desc = row.querySelector(`[${DATA_ATTR}]`)
        if (desc instanceof HTMLElement) {
          desc.classList.remove('pmc-desc')
          desc.removeAttribute(DATA_ATTR)
        }
        row.removeAttribute('data-pmc-active')
      }

      function ensureCard() {
        if (state.card !== null && document.body.contains(state.card)) return state.card
        const card = document.createElement('div')
        card.className = 'pmc-detail'
        card.setAttribute('aria-hidden', 'true')
        card.hidden = true
        const arrow = document.createElement('span')
        arrow.className = 'pmc-arrow'
        const scroll = document.createElement('div')
        scroll.className = 'pmc-detail-scroll'
        const title = document.createElement('p')
        title.className = 'pmc-detail-title'
        const body = document.createElement('p')
        body.className = 'pmc-detail-body'
        scroll.append(title, body)
        card.append(arrow, scroll)
        document.body.append(card)
        state.card = card
        return card
      }

      /** Place the card beside the active row and aim the arrow at that row. */
      function placeCard(row) {
        const card = state.card
        if (card === null || card.hidden || state.menu === null) return
        const menuRect = state.menu.getBoundingClientRect()
        const rowRect = row.getBoundingClientRect()
        const width = card.offsetWidth
        const height = card.offsetHeight
        const center = Math.min(window.innerHeight - EDGE, Math.max(EDGE, rowRect.top + rowRect.height / 2))
        const top = Math.max(EDGE, Math.min(center - height / 2, window.innerHeight - height - EDGE))

        let left = menuRect.right + DETAIL_GAP
        let side = 'left'
        if (left + width > window.innerWidth - EDGE) {
          left = menuRect.left - width - DETAIL_GAP
          side = 'right'
        }
        if (left < EDGE) {
          // Neither side fits: stack below the row, flipping above if needed.
          left = Math.max(EDGE, Math.min(menuRect.left, window.innerWidth - width - EDGE))
          let below = rowRect.bottom + DETAIL_GAP
          side = 'below'
          if (below + height > window.innerHeight - EDGE) {
            below = rowRect.top - height - DETAIL_GAP
            side = 'above'
          }
          card.style.top = `${Math.max(EDGE, Math.min(below, window.innerHeight - height - EDGE))}px`
          card.style.setProperty('--pmc-arrow-left', `${Math.round(Math.min(Math.max(rowRect.left + rowRect.width / 2 - left, 12), width - 12))}px`)
        } else {
          card.style.top = `${top}px`
          card.style.setProperty('--pmc-arrow-top', `${Math.round(Math.min(Math.max(center - top, 12), height - 12))}px`)
        }
        card.style.left = `${left}px`
        card.dataset.side = side
      }

      function showCard(row) {
        const desc = row.querySelector(`[${DATA_ATTR}]`)
        if (!(desc instanceof HTMLElement) || state.menu === null) return
        const text = desc.getAttribute(DATA_ATTR) ?? ''
        if (text === '') return
        const pair = labelPair(row)
        const card = ensureCard()
        const title = card.querySelector('.pmc-detail-title')
        const body = card.querySelector('.pmc-detail-body')
        if (title !== null) title.textContent = pair === null ? '' : (pair.name.textContent ?? '').trim()
        if (body !== null) body.textContent = text
        card.hidden = false
        placeCard(row)
      }

      function hideCard() {
        if (state.card !== null) state.card.hidden = true
        if (state.active !== null) {
          state.active.removeAttribute('data-pmc-active')
          state.active = null
        }
      }

      function setActive(row) {
        if (state.active === row) return
        if (state.active !== null) state.active.removeAttribute('data-pmc-active')
        state.active = row
        if (row !== null) {
          row.setAttribute('data-pmc-active', 'true')
          showCard(row)
        } else hideCard()
      }

      function activeRowFrom(target) {
        if (!(target instanceof Element)) return null
        const row = target.closest(ROW_SELECTOR)
        return row !== null && state.menu !== null && state.menu.contains(row) ? row : null
      }

      function onOver(event) {
        cancelLeave()
        if (state.menu === null || !state.menu.contains(event.target)) return
        // Keyboard navigation owns the card while a row is visibly focused.
        const active = document.activeElement
        if (FOCUS_VISIBLE_SUPPORTED && active instanceof HTMLElement
          && state.menu.contains(active) && active.matches(':focus-visible')) return
        const row = activeRowFrom(event.target)
        // Moving over separators/padding inside the menu keeps the last row's
        // card instead of flashing it away mid-transit.
        if (row !== null) setActive(row)
      }

      function onFocus(event) {
        cancelLeave()
        const row = activeRowFrom(event.target)
        if (row !== null) setActive(row)
      }

      function isInsidePanel(target) {
        if (!(target instanceof Node)) return false
        return (state.menu !== null && state.menu.contains(target))
          || (state.card !== null && state.card.contains(target))
      }

      /** True when the pointer sits in the corridor between menu and card. */
      function inCorridor(x, y) {
        if (state.menu === null || state.card === null || state.card.hidden) return false
        const m = state.menu.getBoundingClientRect()
        const c = state.card.getBoundingClientRect()
        const pad = 16
        const side = state.card.dataset.side
        if (side === 'left' || side === 'right') {
          const x1 = Math.min(m.right, c.left) - pad
          const x2 = Math.max(m.right, c.left) + pad
          const y1 = Math.min(m.top, c.top) - pad
          const y2 = Math.max(m.bottom, c.bottom) + pad
          return x >= x1 && x <= x2 && y >= y1 && y <= y2
        }
        const x1 = Math.min(m.left, c.left) - pad
        const x2 = Math.max(m.right, c.right) + pad
        const y1 = Math.min(m.bottom, c.top) - pad
        const y2 = Math.max(m.bottom, c.top) + pad
        return x >= x1 && x <= x2 && y >= y1 && y <= y2
      }

      function onDocMove(event) {
        if (state.leaveTimer === null) return
        if (inCorridor(event.clientX, event.clientY)) cancelLeave()
      }

      function onLeave(event) {
        // The detail card sits outside the portaled menu. Keep it open while
        // the pointer moves between the menu and the card, including its
        // scrollbar. Crossing the empty gap arms a short grace instead of an
        // immediate hide, so the card survives the transit.
        if (isInsidePanel(event.relatedTarget)) { cancelLeave(); return }
        scheduleLeave()
      }

      function onViewportChange() {
        if (state.active !== null) placeCard(state.active)
      }

      function install(menu) {
        const rows = Array.from(menu.querySelectorAll(ROW_SELECTOR))
        let decorated = 0
        for (const row of rows) if (hideRow(row)) decorated++
        if (decorated === 0) return
        state.menu = menu
        state.rows = rows.filter(row => row.querySelector(`[${DATA_ATTR}]`) !== null)
        menu.addEventListener('pointerover', onOver)
        menu.addEventListener('focusin', onFocus)
        menu.addEventListener('pointerleave', onLeave)
        menu.addEventListener('focusout', onLeave)
        const card = ensureCard()
        card.addEventListener('pointerenter', cancelLeave)
        card.addEventListener('pointerleave', onLeave)
        card.addEventListener('focusout', onLeave)
        window.addEventListener('scroll', onViewportChange, true)
        window.addEventListener('resize', onViewportChange)
        document.addEventListener('pointermove', onDocMove, true)
        state.menuObserver = new MutationObserver(() => {
          const current = Array.from(menu.querySelectorAll(ROW_SELECTOR))
          for (const row of current) hideRow(row)
          state.rows = current.filter(row => row.querySelector(`[${DATA_ATTR}]`) !== null)
          if (state.active !== null && !current.includes(state.active)) setActive(null)
        })
        state.menuObserver.observe(menu, { childList: true, subtree: true })
      }

      function uninstall() {
        if (state.menu !== null) {
          state.menu.removeEventListener('pointerover', onOver)
          state.menu.removeEventListener('focusin', onFocus)
          state.menu.removeEventListener('pointerleave', onLeave)
          state.menu.removeEventListener('focusout', onLeave)
          if (state.card !== null) {
            state.card.removeEventListener('pointerenter', cancelLeave)
            state.card.removeEventListener('pointerleave', onLeave)
            state.card.removeEventListener('focusout', onLeave)
          }
          for (const row of state.rows) restoreRow(row)
        }
        window.removeEventListener('scroll', onViewportChange, true)
        window.removeEventListener('resize', onViewportChange)
        document.removeEventListener('pointermove', onDocMove, true)
        cancelLeave()
        state.menuObserver?.disconnect()
        state.menuObserver = null
        hideCard()
        state.menu = null
        state.rows = []
      }

      function scan() {
        let target = null
        for (const menu of document.querySelectorAll('[role="menu"]')) {
          if (isPresetMenu(menu)) { target = menu; break }
        }
        if (target !== null) {
          if (state.menu !== target) { uninstall(); install(target) }
          return
        }
        if (state.menu !== null) uninstall()
      }

      function scheduleScan() {
        if (state.frame !== 0) return
        state.frame = requestAnimationFrame(() => {
          state.frame = 0
          try { scan() } catch (error) { console.error('[preset-menu-compress] scan failed:', error) }
        })
      }

      return {
        apply(ctx) {
          let style = document.getElementById('pmc-style')
          if (style === null) {
            style = document.createElement('style')
            style.id = 'pmc-style'
            style.textContent = CSS
            document.head.append(style)
          }
          state.observer = new MutationObserver(scheduleScan)
          state.observer.observe(document.body, { childList: true, subtree: true })
          scheduleScan()
          ctx.effect(() => () => {
            state.observer?.disconnect()
            state.observer = null
            if (state.frame !== 0) cancelAnimationFrame(state.frame)
            state.frame = 0
            uninstall()
            if (state.card !== null) { state.card.remove(); state.card = null }
            style.remove()
          }, 'preset-menu-compress: cleanup')
        },
      }
    },
  }
})())
