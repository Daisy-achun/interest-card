export const collectPcSdkControls = (includeElements = false) => {
  const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const roots = [document];
  for (let index = 0; index < roots.length; index += 1) {
    for (const element of roots[index].querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const visible = element => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    for (let current = element; current; current = current.parentElement ?? current.getRootNode().host) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const selectorOf = element => {
    const parts = [];
    for (let current = element; current; current = current.parentElement) {
      parts.unshift(`${current.tagName.toLowerCase()}:nth-child(${Array.from(current.parentNode.children).indexOf(current) + 1})`);
    }
    const selector = parts.join(' > ');
    const host = element.getRootNode().host;
    return host ? `${selectorOf(host)} >>> ${selector}` : selector;
  };
  const controls = [];
  for (const root of roots) {
    for (const element of root.querySelectorAll('*')) {
      if (!visible(element) || element.matches('html,body,script,style,iframe')) continue;
      const editable = element.matches('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=color]):not([type=file]),textarea,[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only]');
      const scroller = element.scrollHeight > element.clientHeight + 1 &&
        ['auto', 'scroll', 'overlay'].includes(getComputedStyle(element).overflowY);
      const canvas = element.matches('canvas');
      const native = element.matches('button,a[href],input:not([type=hidden]),select,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=option],[role=combobox],[role=slider],[bindtap],[catchtap],[onclick],.tt-_-button');
      const eventNames = ['bindtap', 'catchtap', 'onClick', 'onTap'];
      const props = element.$nodeInstance$?.props;
      const pcsdkHandler = eventNames.some(name => typeof props?.[name] === 'function');
      const propertyNames = Object.keys(element);
      const reactKey = propertyNames.find(key => key.startsWith('__reactProps$'));
      const reactHandler = eventNames.some(name => typeof element[reactKey]?.[name] === 'function');
      const touchHandler = ['onTouchStart', 'onTouchEnd', 'bindtouchstart', 'bindtouchend']
        .some(name => typeof props?.[name] === 'function' || typeof element[reactKey]?.[name] === 'function');
      const domHandler = typeof element.onclick === 'function' &&
        !propertyNames.some(key => key.startsWith('__reactContainer$'));
      const pointer = getComputedStyle(element).cursor === 'pointer' &&
        getComputedStyle(element.parentElement || element.getRootNode().host || element).cursor !== 'pointer';
      const focusable = element.hasAttribute('tabindex') && element.tabIndex >= 0;
      const classes = normalize(element.className);
      const inferred = /(?:^|[\s_-])(?:cta|btn|button|option|tab|choice)(?:$|[\s_-])/i.test(classes) &&
        !/(?:text|label|mark|track|fill|options|tabs|list|group|container)(?:$|\s)/i.test(classes);
      const clickable = native || pcsdkHandler || reactHandler || domHandler;
      const explicit = clickable || touchHandler;
      if (!canvas && !editable && !scroller && !explicit && !inferred && !pointer && !focusable) continue;
      if (!canvas && !explicit && !editable && !scroller && controls.some(control =>
        control.explicit && control.element.contains(element))) continue;
      if (!explicit && !editable && !scroller && element.querySelector('input,textarea,button,select')) continue;
      const labelledBy = (element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
        .map(id => element.getRootNode().querySelector(`#${CSS.escape(id)}`)?.textContent || '').join(' ').trim();
      const ariaLabel = element.getAttribute('aria-label') || props?.ariaLabel || element.getAttribute('arialabel');
      const label = normalize(labelledBy || ariaLabel ||
        Array.from(element.labels || []).map(label => label.innerText).join(' ') || element.getAttribute('placeholder') ||
        element.innerText || element.getAttribute('title') || element.getAttribute('alt') ||
        (element.matches('input[type=button],input[type=submit],input[type=reset]') ? element.value : ''));
      const role = canvas ? 'canvas' : editable ? 'textbox' : element.getAttribute('role') ||
        (element.matches('input[type=checkbox]') ? 'checkbox' : element.matches('input[type=radio]') ? 'radio' :
          element.matches('input[type=range]') ? 'slider' : element.matches('a') ? 'link' :
            element.matches('select') ? 'select' : scroller && !explicit ? 'scroll' : explicit ? 'button' : 'generic');
      const rect = element.getBoundingClientRect();
      const disabled = Boolean(element.matches(':disabled') || element.closest('[inert],[aria-disabled=true]') || props?.disabled);
      const evidence = [
        ...(native || editable ? ['semantic'] : []), ...(pcsdkHandler ? ['pcsdk-handler'] : []),
        ...(canvas ? ['canvas'] : []),
        ...(reactHandler ? ['react-handler'] : []), ...(domHandler ? ['dom-handler'] : []),
        ...(touchHandler ? ['touch-handler'] : []),
        ...(scroller ? ['scroll'] : []), ...(pointer ? ['cursor'] : []),
        ...(focusable ? ['focusable'] : []), ...(inferred ? ['class-name'] : []),
      ];
      const confidence = explicit || editable || canvas ? 'high' : scroller ? 'structural' : 'low';
      controls.push({
        element,
        explicit,
        selector: selectorOf(element), label: label.slice(0, 180), role, disabled,
        ...(element.getAttribute('data-testid') ? { testId: element.getAttribute('data-testid') } : {}),
        evidence, confidence,
        actions: [...(clickable ? ['click'] : touchHandler ? ['touch'] : []),
          ...(editable && !element.readOnly ? ['fill'] : []), ...(scroller ? ['scroll'] : []),
          ...(canvas ? ['tap'] : [])],
        ...(ariaLabel && !element.getAttribute('aria-label') ? { labelSource: props?.ariaLabel ? 'pcsdk-props' : 'arialabel' } : {}),
        ...(editable && element.readOnly ? { readonly: true } : {}),
        ...(!label && !['canvas', 'textbox', 'scroll'].includes(role)
          ? { diagnostics: ['missing-accessible-label'] } : {}),
        ...(canvas ? { size: { width: rect.width, height: rect.height } } : {}),
        signature: JSON.stringify([element.tagName, classes, label, element.getAttribute('type'), disabled]),
        ...(editable ? { value: element.type === 'password' ? '[redacted]' : String(element.value ?? element.textContent ?? '') } : {}),
        offscreen: rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth,
        ...(scroller ? { scrollTop: Math.round(element.scrollTop), scrollHeight: element.scrollHeight, clientHeight: element.clientHeight } : {}),
      });
    }
  }
  const filtered = controls.filter(control => control.confidence !== 'low' || !controls.some(candidate =>
    candidate !== control && candidate.confidence === 'high' && control.element.contains(candidate.element)));
  return filtered.map(({ element, explicit, ...control }) => ({ ...control, ...(includeElements ? { element } : {}) }));
};

export const inMainWorld = async (client, sessionId, contextId, callback) => {
  const isolated = await client.call('Runtime.evaluate', { expression: 'document', contextId }, sessionId);
  if (!isolated.result?.objectId) throw new Error('Business document unavailable');
  let main;
  try {
    const { node } = await client.call('DOM.describeNode', { objectId: isolated.result.objectId }, sessionId);
    const { object } = await client.call('DOM.resolveNode', { backendNodeId: node.backendNodeId }, sessionId);
    main = object;
    return await callback(object.objectId, node.backendNodeId);
  } finally {
    for (const objectId of [isolated.result.objectId, main?.objectId].filter(Boolean)) {
      await client.call('Runtime.releaseObject', { objectId }, sessionId).catch(() => {});
    }
  }
};

export const readPcSdkControls = (client, sessionId, contextId) =>
  inMainWorld(client, sessionId, contextId, async (objectId, documentNodeId) => {
    const group = `pcsdk-controls-${contextId}`;
    try {
      const collected = await client.call('Runtime.callFunctionOn', {
        objectId, objectGroup: group,
        functionDeclaration: `function() { return (${collectPcSdkControls.toString()})(true); }`,
      }, sessionId);
      if (collected.exceptionDetails || !collected.result?.objectId) throw new Error('Control discovery failed');
      const arrayId = collected.result.objectId;
      const metadata = await client.call('Runtime.callFunctionOn', {
        objectId: arrayId, returnByValue: true,
        functionDeclaration: 'function() { return this.map(({element, ...control}) => control); }',
      }, sessionId);
      const controls = await Promise.all(metadata.result.value.map(async (control, index) => {
        const element = await client.call('Runtime.callFunctionOn', {
          objectId: arrayId, objectGroup: group, functionDeclaration: `function() { return this[${index}].element; }`,
        }, sessionId);
        const { node } = await client.call('DOM.describeNode', { objectId: element.result.objectId }, sessionId);
        return { ...control, backendNodeId: node.backendNodeId };
      }));
      return { controls, documentNodeId };
    } finally {
      await client.call('Runtime.releaseObjectGroup', { objectGroup: group }, sessionId).catch(() => {});
    }
  });
