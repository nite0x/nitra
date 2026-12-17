// Keep the visible, form-associated trigger. Both React and the legacy controllers
// consume its change event and can restore its value after a rejected write.
(() => {
  let current;
  function trigger(node) {
    return node instanceof HTMLSelectElement && !node.multiple && node.size <= 1 &&
      !node.matches(':disabled,[hidden],[data-searchable-select]') && !node.querySelector('optgroup');
  }
  function open(select) {
    current?.close();
    const options = Array.from(select.options).filter(o => !o.hidden);
    if (!options.some(o => !o.disabled)) return;
    select.focus({preventScroll:true});
    const menu = document.createElement('div');
    menu.className = 'nitra-choice-menu';
    menu.popover = 'manual';
    menu.dataset.state = 'open';
    menu.id = 'nitra-choice-list';
    menu.setAttribute('role','listbox');
    menu.setAttribute('aria-label',select.getAttribute('aria-label') || select.labels?.[0]?.innerText || select.id);
    select.setAttribute('aria-controls',menu.id);
    select.setAttribute('aria-expanded','true');
    let index = options.findIndex(o => o.selected && !o.disabled);
    if (index < 0) index = options.findIndex(o => !o.disabled);
    let query = '', last = 0;
    function close() {
      current = null;
      menu.remove();
      for (const attr of ['aria-controls','aria-expanded','aria-activedescendant']) select.removeAttribute(attr);
    }
    function choose(option) {
      if (option.disabled || !option.isConnected || select.matches(':disabled')) return;
      close();
      if (select.selectedIndex === option.index) return;
      select.selectedIndex = option.index;
      select.dispatchEvent(new Event('input',{bubbles:true}));
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }
    const rows = options.map((option,i) => {
      const row = document.createElement('div');
      row.id = menu.id + '-' + i;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected',String(option.selected));
      row.setAttribute('aria-disabled',String(option.disabled));
      const label = document.createElement('span');
      label.textContent = row.title = option.label;
      if (select.matches('#defaultAgentSelect,[data-agent-picker]')) {
        const icon = select.closest('form, .nitra-assistant-select-wrap')?.querySelector('[data-icon-for="'+CSS.escape(option.value)+'"] > *');
        if (icon) row.append(icon.cloneNode(true));
      }
      row.append(label);
      row.onpointermove = () => { if (!option.disabled) highlight(i,false); };
      row.onclick = () => choose(option);
      menu.append(row);
      return row;
    });
    function highlight(i,scroll=true) {
      rows[index].classList.remove('active');
      index = i;
      rows[i].classList.add('active');
      select.setAttribute('aria-activedescendant',rows[i].id);
      if (scroll) rows[i].scrollIntoView({block:'nearest'});
    }
    function key(event) {
      const k = event.key;
      if (k === 'Tab') return close();
      if (event.metaKey || event.ctrlKey || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (k === 'Escape') return close();
      if (k === 'Enter' || k === ' ') return choose(options[index]);
      const step = k === 'ArrowUp' || k === 'End' ? -1 : 1;
      let start = k === 'Home' ? -1 : k === 'End' ? 0 : index;
      const typing = k.length === 1;
      if (typing) {
        query = (performance.now()-last > 700 ? '' : query) + k.toLocaleLowerCase();
        last = performance.now();
      } else if (!['ArrowUp','ArrowDown','Home','End'].includes(k)) return;
      for (let n=1;n<=options.length;n++) {
        const i = (start+step*n+options.length)%options.length;
        if (!options[i].disabled && (!typing || options[i].label.toLocaleLowerCase().startsWith(query))) return highlight(i);
      }
    }
    menu.onmousedown = e => e.preventDefault();
    select.parentElement.append(menu);
    menu.showPopover();
    const rect = select.getBoundingClientRect();
    const pane = select.closest('.workspace-page,#workspaceMainView,dialog,.settings-sections')?.getBoundingClientRect();
    const left = Math.max(0,pane?.left || 0)+5, right = Math.min(innerWidth,pane?.right || innerWidth)-5;
    const above = rect.top - Math.max(0,pane?.top || 0)-10;
    const below = Math.min(innerHeight,pane?.bottom || innerHeight)-rect.bottom-10;
    menu.style.width = Math.min(right-left, Math.max(rect.width,menu.scrollWidth+4,160))+'px';
    menu.style.left = Math.max(left, Math.min(rect.left,right-menu.offsetWidth))+'px';
    const flip = below < menu.offsetHeight && above > below;
    menu.style.maxHeight = Math.min(344,flip ? above : below)+'px';
    menu.style.top = (flip ? rect.top-6-menu.offsetHeight : rect.bottom+6)+'px';
    current = {select,menu,key,close};
    highlight(index);
  }
  document.addEventListener('pointerdown',event => {
    if (current?.menu.contains(event.target)) return;
    const previous = current?.select;
    current?.close();
    if (event.button || !trigger(event.target) || !HTMLElement.prototype.showPopover) return;
    event.preventDefault();
    if (previous !== event.target) open(event.target);
  },true);
  document.addEventListener('keydown',event => {
    if (current && (!current.menu.isConnected || current.select.matches(':disabled') || !current.select.getClientRects().length)) current.close();
    if (current) return current.key(event);
    if (!trigger(event.target) || !HTMLElement.prototype.showPopover || event.isComposing || event.metaKey || event.ctrlKey) return;
    if (['Enter',' ','ArrowUp','ArrowDown','Home','End'].includes(event.key) || event.key.length === 1) {
      event.preventDefault();
      open(event.target);
      if (!['Enter',' '].includes(event.key)) current?.key(event);
    }
  },true);
  document.addEventListener('pointerover',e => {
    if (trigger(e.target) && (!e.target.title || e.target.dataset.choiceTitle)) {
      e.target.dataset.choiceTitle = 'true';
      e.target.title = e.target.selectedOptions[0]?.label || '';
    }
  });
  document.addEventListener('focusin',e => { if (current && current.select !== e.target) current.close(); });
  document.addEventListener('scroll',e => { if (current && e.target !== current.menu) current.close(); },true);
  window.addEventListener('resize',()=>current?.close());
  window.addEventListener('blur',()=>current?.close());
})();
