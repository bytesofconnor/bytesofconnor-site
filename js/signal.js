(function () {
	const DESKTOP_QUERY = '(min-width: 1024px)';
	const MILESTONE_PREVIEW = 4;

	let catalog = null;
	let state = {
		status: 'loading',
		theme: null,
		source: 'all',
		query: '',
		eraId: 'era-1',
		drawerItemId: null,
		transcriptOpen: false,
		expandedMilestones: {},
		openReceipts: {},
	};
	let lastAction = null;
	let drawerOpener = null;
	let observer = null;
	let eraRatios = {};
	let desktopBound = false;
	let drag = null;
	let suppressClick = false;

	function escapeHtml(value) {
		return String(value == null ? '' : value)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	function text(value) {
		return value == null ? '' : String(value);
	}

	function isDesktop() {
		return window.matchMedia(DESKTOP_QUERY).matches;
	}

	function reduce(current, action) {
		switch (action.type) {
			case 'LOAD_OK':
				return Object.assign({}, current, { status: 'ready' });
			case 'LOAD_FAIL':
				return Object.assign({}, current, { status: 'error' });
			case 'SET_THEME':
				return Object.assign({}, current, { theme: action.theme });
			case 'SET_SOURCE':
				return Object.assign({}, current, { source: action.source });
			case 'SET_QUERY':
				return Object.assign({}, current, { query: action.query });
			case 'SCRUB_ERA':
			case 'SYNC_ERA':
				return Object.assign({}, current, { eraId: action.eraId });
			case 'OPEN_DRAWER':
				return Object.assign({}, current, {
					drawerItemId: action.itemId,
					transcriptOpen: false,
				});
			case 'CLOSE_DRAWER':
				return Object.assign({}, current, {
					drawerItemId: null,
					transcriptOpen: false,
				});
			case 'TOGGLE_TRANSCRIPT':
				if (!current.drawerItemId) return current;
				return Object.assign({}, current, { transcriptOpen: !current.transcriptOpen });
			case 'TOGGLE_MILESTONES': {
				const next = Object.assign({}, current.expandedMilestones);
				next[action.eraId] = !next[action.eraId];
				return Object.assign({}, current, { expandedMilestones: next });
			}
			case 'TOGGLE_RECEIPTS': {
				const next = Object.assign({}, current.openReceipts);
				next[action.eraId] = !next[action.eraId];
				return Object.assign({}, current, { openReceipts: next });
			}
			default:
				return current;
		}
	}

	function itemPasses(item, viewTheme, viewSource, viewQuery) {
		const track = catalog.trackByItemId[item.id];
		if (viewSource === 'bookmarks' && track !== 'bookmark') return false;
		if (viewSource === 'posts' && track !== 'milestone') return false;
		if (viewTheme && !(item.themes || []).includes(viewTheme)) return false;
		if (viewQuery && catalog.haystackById[item.id].indexOf(viewQuery) === -1) return false;
		return true;
	}

	function resolveIds(ids) {
		return ids
			.map(function (id) {
				return catalog.itemsById[id];
			})
			.filter(Boolean);
	}

	function deriveView(current, cat) {
		const query = current.query.trim().toLowerCase();
		return {
			query: query,
			eras: cat.eras.map(function (era) {
				const bookmarks = resolveIds(era.itemIds || []).filter(function (item) {
					return itemPasses(item, current.theme, current.source, query);
				});
				const milestones = resolveIds(era.milestoneIds || []).filter(function (item) {
					return itemPasses(item, current.theme, current.source, query);
				});
				const expanded = !!current.expandedMilestones[era.id];
				const collapse = milestones.length > MILESTONE_PREVIEW && !expanded;
				return {
					era: era,
					bookmarks: bookmarks,
					milestones: milestones,
					visibleMilestones: collapse ? milestones.slice(0, MILESTONE_PREVIEW) : milestones,
					hiddenMilestoneCount: collapse ? milestones.length - MILESTONE_PREVIEW : 0,
				};
			}),
		};
	}

	function buildCatalog(payload) {
		const themes = payload.themes;
		const eras = payload.eras;
		const items = payload.items;
		const itemsById = {};
		const erasById = {};
		const themeBySlug = {};
		const citationsByEra = {};
		const trackByItemId = {};
		const haystackById = {};
		let maxThemeCount = 0;

		items.forEach(function (item) {
			itemsById[item.id] = item;
			haystackById[item.id] = [
				text(item.text),
				text(item.keyQuote),
				text(item.takeaway),
				text(item.transcriptExcerpt),
				text(item.transcriptFull),
				text(item.authorName),
				text(item.authorHandle),
			]
				.join('\n')
				.toLowerCase();
		});

		eras.forEach(function (era) {
			erasById[era.id] = era;
			citationsByEra[era.id] = {};
			(era.citations || []).forEach(function (citation) {
				citationsByEra[era.id][citation.num] = citation.itemId;
			});
			(era.itemIds || []).forEach(function (id) {
				trackByItemId[id] = 'bookmark';
			});
			(era.milestoneIds || []).forEach(function (id) {
				trackByItemId[id] = 'milestone';
			});
			const counts = era.themeCounts || {};
			Object.keys(counts).forEach(function (slug) {
				if (counts[slug] > maxThemeCount) maxThemeCount = counts[slug];
			});
		});

		themes.forEach(function (theme) {
			themeBySlug[theme.slug] = theme;
		});

		return {
			themes: themes,
			eras: eras,
			items: items,
			itemsById: itemsById,
			erasById: erasById,
			themeBySlug: themeBySlug,
			citationsByEra: citationsByEra,
			trackByItemId: trackByItemId,
			haystackById: haystackById,
			maxThemeCount: maxThemeCount || 1,
			generatedAt: payload.generatedAt || '',
		};
	}

	async function loadCatalog() {
		const response = await fetch('../data/signal.json', { cache: 'no-cache' });
		if (!response.ok) throw new Error('signal.json request failed');
		const payload = await response.json();
		if (!Array.isArray(payload.themes) || !Array.isArray(payload.eras) || !Array.isArray(payload.items)) {
			throw new Error('signal.json is missing themes, eras, or items');
		}
		return buildCatalog(payload);
	}

	function renderSynopsis(era, paragraph) {
		const parts = String(paragraph || '').split(/(\[\d+\])/g);
		return parts
			.map(function (part) {
				const match = part.match(/^\[(\d+)\]$/);
				if (!match) return escapeHtml(part);
				const num = Number(match[1]);
				const itemId = catalog.citationsByEra[era.id] && catalog.citationsByEra[era.id][num];
				if (!itemId || !catalog.itemsById[itemId]) return escapeHtml(part);
				return (
					'<button type="button" class="signal-cite" data-item-id="' +
					escapeHtml(itemId) +
					'" aria-label="Citation ' +
					escapeHtml(String(num)) +
					'">[' +
					escapeHtml(String(num)) +
					']</button>'
				);
			})
			.join('');
	}

	function cardBlurb(item) {
		return text(item.keyQuote) || text(item.takeaway) || text(item.text);
	}

	function renderItem(item, track) {
		const themes = (item.themes || []).join(' ');
		return (
			'<button type="button" class="signal-item" data-item-id="' +
			escapeHtml(item.id) +
			'" data-track="' +
			escapeHtml(track) +
			'" data-themes="' +
			escapeHtml(themes) +
			'">' +
			'<span class="signal-item-meta">' +
			escapeHtml(text(item.date)) +
			' · ' +
			escapeHtml(text(item.authorName)) +
			'</span>' +
			'<span class="signal-item-quote">' +
			escapeHtml(cardBlurb(item)) +
			'</span>' +
			'</button>'
		);
	}

	function renderTrack(heading, items, track) {
		if (!items.length) return '';
		return (
			'<div class="signal-track">' +
			'<h3 class="signal-track-heading">' +
			escapeHtml(heading) +
			'</h3>' +
			items
				.map(function (item) {
					return renderItem(item, track);
				})
				.join('') +
			'</div>'
		);
	}

	function renderEra(entry, current) {
		const era = entry.era;
		const receiptsOpen = !!current.openReceipts[era.id];
		const bothEmpty = !entry.bookmarks.length && !entry.milestones.length;
		let tracks = renderTrack('Saved', entry.bookmarks, 'bookmark');
		tracks += renderTrack('My posts', entry.visibleMilestones, 'milestone');
		if (entry.hiddenMilestoneCount) {
			tracks +=
				'<button type="button" class="signal-more-milestones" data-era-id="' +
				escapeHtml(era.id) +
				'">+' +
				entry.hiddenMilestoneCount +
				' more</button>';
		} else if (current.expandedMilestones[era.id] && entry.milestones.length > MILESTONE_PREVIEW) {
			tracks +=
				'<button type="button" class="signal-more-milestones" data-era-id="' +
				escapeHtml(era.id) +
				'">Show fewer</button>';
		}
		if (bothEmpty) {
			tracks += '<p class="signal-empty">No matching saves or posts.</p>';
		}

		return (
			'<article class="signal-era" data-era-id="' +
			escapeHtml(era.id) +
			'">' +
			'<header class="signal-era-header">' +
			'<p class="signal-era-date">' +
			escapeHtml(text(era.dateLabel)) +
			'</p>' +
			'<h2 class="signal-era-title">' +
			escapeHtml(text(era.title)) +
			'</h2>' +
			'<p class="signal-era-subtitle">' +
			escapeHtml(text(era.subtitle)) +
			'</p>' +
			'</header>' +
			'<div class="signal-era-body">' +
			'<div class="signal-era-copy">' +
			(era.synopsisParagraphs || [])
				.map(function (paragraph) {
					return '<p class="signal-synopsis">' + renderSynopsis(era, paragraph) + '</p>';
				})
				.join('') +
			'<ul class="signal-shifts">' +
			(era.keyShifts || [])
				.map(function (shift) {
					return '<li>' + escapeHtml(shift) + '</li>';
				})
				.join('') +
			'</ul>' +
			'<button type="button" class="signal-receipts-toggle" data-era-id="' +
			escapeHtml(era.id) +
			'" aria-expanded="' +
			(receiptsOpen ? 'true' : 'false') +
			'">' +
			(receiptsOpen ? 'Hide saves and posts' : 'Show saves and posts') +
			'</button>' +
			'</div>' +
			'<div class="signal-receipts' +
			(receiptsOpen ? ' is-open' : '') +
			'">' +
			tracks +
			'</div>' +
			'</div>' +
			'</article>'
		);
	}

	function renderMomentum(current) {
		const root = document.getElementById('signal-momentum');
		if (!root) return;
		root.classList.toggle('is-filtered', !!current.theme);
		root.innerHTML = catalog.eras
			.map(function (era) {
				const counts = era.themeCounts || {};
				const bars = catalog.themes
					.map(function (theme) {
						const count = counts[theme.slug] || 0;
						const height = count ? (count / catalog.maxThemeCount) * 100 : 0;
						const active = current.theme === theme.slug ? ' is-active' : '';
						const style = count ? 'height:' + height + '%' : 'height:2px';
						return (
							'<span class="signal-momentum-bar' +
							active +
							'" data-theme="' +
							escapeHtml(theme.slug) +
							'" style="' +
							style +
							'"></span>'
						);
					})
					.join('');
				return (
					'<button type="button" class="signal-momentum-era" data-era-id="' +
					escapeHtml(era.id) +
					'">' +
					'<span class="signal-momentum-bars">' +
					bars +
					'</span>' +
					'<span class="signal-momentum-label">' +
					escapeHtml(text(era.dateLabel)) +
					'</span>' +
					'</button>'
				);
			})
			.join('');
	}

	function renderFilters(current) {
		const select = document.getElementById('signal-theme');
		if (select && select.options.length <= 1) {
			catalog.themes.forEach(function (theme) {
				const option = document.createElement('option');
				option.value = theme.slug;
				option.textContent = theme.label;
				select.appendChild(option);
			});
		}
		if (select) select.value = current.theme || '';

		document.querySelectorAll('.signal-source').forEach(function (button) {
			button.setAttribute('aria-pressed', button.getAttribute('data-source') === current.source ? 'true' : 'false');
		});

		const search = document.getElementById('signal-search');
		if (search && search.value !== current.query) search.value = current.query;

		const count = document.getElementById('signal-count');
		if (count && catalog) {
			const view = deriveView(current, catalog);
			const total = view.eras.reduce(function (sum, entry) {
				return sum + entry.bookmarks.length + entry.milestones.length;
			}, 0);
			count.textContent = total === 1 ? '1 save or post' : total + ' saves and posts';
		}
	}

	function renderRail(current, view) {
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		rail.innerHTML = view.eras
			.map(function (entry) {
				return renderEra(entry, current);
			})
			.join('');
	}

	function renderScrubber() {
		const root = document.getElementById('signal-scrubber');
		if (!root) return;
		root.innerHTML = catalog.eras
			.map(function (era) {
				return (
					'<button type="button" class="signal-scrubber-era" data-era-id="' +
					escapeHtml(era.id) +
					'">' +
					escapeHtml(text(era.dateLabel)) +
					'</button>'
				);
			})
			.join('');
	}

	function renderDrawer(current) {
		const drawer = document.getElementById('signal-drawer');
		const body = document.getElementById('signal-drawer-body');
		if (!drawer || !body) return;

		if (!current.drawerItemId) {
			drawer.hidden = true;
			body.innerHTML = '';
			return;
		}

		const item = catalog.itemsById[current.drawerItemId];
		if (!item) {
			drawer.hidden = true;
			body.innerHTML = '';
			return;
		}

		drawer.hidden = false;
		let html =
			'<p class="signal-drawer-kicker">' +
			escapeHtml(text(item.date)) +
			' · ' +
			escapeHtml(text(item.kind)) +
			'</p>' +
			'<h2 class="signal-drawer-title" id="signal-drawer-title">' +
			escapeHtml(text(item.authorName)) +
			' <span>@' +
			escapeHtml(text(item.authorHandle)) +
			'</span></h2>';

		if (item.keyQuote) {
			html += '<p class="signal-drawer-quote">' + escapeHtml(item.keyQuote) + '</p>';
		}
		if (item.text) {
			html += '<p class="signal-drawer-text">' + escapeHtml(item.text) + '</p>';
		}
		if (item.takeaway) {
			html += '<p class="signal-drawer-takeaway">' + escapeHtml(item.takeaway) + '</p>';
		}
		if (item.transcriptExcerpt) {
			html += '<p class="signal-drawer-excerpt">' + escapeHtml(item.transcriptExcerpt) + '</p>';
		}
		if (item.transcriptStatus === 'silent' || item.transcriptStatus === 'blocked') {
			html += '<p class="signal-drawer-note">No transcript for this video.</p>';
		}
		if (item.transcriptFull) {
			html +=
				'<button type="button" class="signal-transcript-toggle">' +
				(current.transcriptOpen ? 'Hide full transcript' : 'Show full transcript') +
				'</button>';
			if (current.transcriptOpen) {
				html += '<p class="signal-transcript-full">' + escapeHtml(item.transcriptFull) + '</p>';
			}
		}
		html +=
			'<a class="signal-drawer-x" href="' +
			escapeHtml(text(item.url)) +
			'" target="_blank" rel="noopener noreferrer">View on X</a>';
		body.innerHTML = html;
	}

	function paintEraHighlight() {
		document.querySelectorAll('.signal-era').forEach(function (era) {
			era.classList.toggle('is-current', era.getAttribute('data-era-id') === state.eraId);
		});
		document.querySelectorAll('.signal-momentum-era, .signal-scrubber-era').forEach(function (button) {
			if (button.getAttribute('data-era-id') === state.eraId) {
				button.setAttribute('aria-current', 'true');
			} else {
				button.removeAttribute('aria-current');
			}
		});
	}

	function renderStatus(current) {
		const status = document.getElementById('signal-status');
		if (!status) return;
		if (current.status === 'loading') status.textContent = 'Loading the timeline…';
		else if (current.status === 'error') status.textContent = 'The timeline could not load.';
		else status.textContent = '';
	}

	function scrollEraIntoView(eraId) {
		const era = document.querySelector('.signal-era[data-era-id="' + eraId + '"]');
		const rail = document.getElementById('signal-rail');
		if (!era) return;
		if (isDesktop() && rail) {
			rail.scrollTo({ left: era.offsetLeft });
		} else {
			era.scrollIntoView({ block: 'start' });
		}
	}

	function observeEras() {
		if (observer) observer.disconnect();
		const rail = document.getElementById('signal-rail');
		const eras = document.querySelectorAll('.signal-era');
		if (!eras.length) return;

		eraRatios = {};
		observer = new IntersectionObserver(
			function (entries) {
				entries.forEach(function (entry) {
					const eraId = entry.target.getAttribute('data-era-id');
					eraRatios[eraId] = entry.isIntersecting ? entry.intersectionRatio : 0;
				});
				let bestId = null;
				let bestRatio = 0;
				Object.keys(eraRatios).forEach(function (eraId) {
					if (eraRatios[eraId] > bestRatio) {
						bestRatio = eraRatios[eraId];
						bestId = eraId;
					}
				});
				if (bestId && bestId !== state.eraId) dispatch({ type: 'SYNC_ERA', eraId: bestId });
			},
			{
				root: isDesktop() ? rail : null,
				threshold: isDesktop() ? 0.55 : 0.4,
			}
		);

		eras.forEach(function (era) {
			observer.observe(era);
		});
	}

	function render(current, cat) {
		renderStatus(current);
		if (current.status !== 'ready' || !cat) return;

		renderMomentum(current);
		renderFilters(current);

		const rail = document.getElementById('signal-rail');
		const previousScroll = rail ? rail.scrollLeft : 0;
		renderRail(current, deriveView(current, cat));
		if (rail && lastAction !== 'SCRUB_ERA') rail.scrollLeft = previousScroll;

		renderScrubber();
		renderDrawer(current);
		paintEraHighlight();
		observeEras();

		const generated = document.getElementById('signal-generated');
		if (generated && cat.generatedAt) {
			generated.textContent = 'Updated ' + String(cat.generatedAt).slice(0, 10) + '.';
		}

		if (lastAction === 'SCRUB_ERA') scrollEraIntoView(current.eraId);

		if (current.drawerItemId) {
			const close = document.querySelector('.signal-drawer-close');
			if (close) close.focus();
		} else if (drawerOpener) {
			const restored = document.querySelector(drawerOpener);
			if (restored) restored.focus();
			drawerOpener = null;
		}
	}

	function dispatch(action) {
		lastAction = action.type;
		if (action.type === 'SYNC_ERA') {
			state = reduce(state, action);
			paintEraHighlight();
			return;
		}
		state = reduce(state, action);
		render(state, catalog);
	}

	function eraIndex(eraId) {
		return catalog.eras.findIndex(function (era) {
			return era.id === eraId;
		});
	}

	function onWheel(event) {
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		const scroller = event.target.closest('.signal-era-copy, .signal-receipts, .signal-era');
		if (scroller) {
			const canUp = scroller.scrollTop > 0;
			const canDown = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
			if (event.deltaY < 0 && canUp) return;
			if (event.deltaY > 0 && canDown) return;
		}
		if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
			rail.scrollLeft += event.deltaY;
			event.preventDefault();
		}
	}

	function onPointerDown(event) {
		if (event.button !== 0) return;
		if (event.target.closest('button, a, input, select, textarea')) return;
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		drag = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startScroll: rail.scrollLeft,
			moved: false,
		};
		rail.classList.add('is-dragging');
		rail.setPointerCapture(event.pointerId);
	}

	function onPointerMove(event) {
		if (!drag || event.pointerId !== drag.pointerId) return;
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		const dx = event.clientX - drag.startX;
		if (Math.abs(dx) > 5) drag.moved = true;
		rail.scrollLeft = drag.startScroll - dx;
	}

	function onPointerUp(event) {
		if (!drag || event.pointerId !== drag.pointerId) return;
		const rail = document.getElementById('signal-rail');
		if (drag.moved) suppressClick = true;
		drag = null;
		if (rail) {
			rail.classList.remove('is-dragging');
			if (rail.hasPointerCapture(event.pointerId)) rail.releasePointerCapture(event.pointerId);
		}
	}

	function onKeyDown(event) {
		if (event.key === 'Escape' && state.drawerItemId) {
			event.preventDefault();
			dispatch({ type: 'CLOSE_DRAWER' });
			return;
		}
		if (!isDesktop() || state.drawerItemId) return;
		const tag = (event.target && event.target.tagName) || '';
		if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		const index = eraIndex(state.eraId);
		const next = event.key === 'ArrowRight' ? index + 1 : index - 1;
		if (next < 0 || next >= catalog.eras.length) return;
		event.preventDefault();
		dispatch({ type: 'SCRUB_ERA', eraId: catalog.eras[next].id });
	}

	function bindDesktop() {
		if (desktopBound) return;
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		rail.addEventListener('wheel', onWheel, { passive: false });
		rail.addEventListener('pointerdown', onPointerDown);
		rail.addEventListener('pointermove', onPointerMove);
		rail.addEventListener('pointerup', onPointerUp);
		rail.addEventListener('pointercancel', onPointerUp);
		desktopBound = true;
	}

	function unbindDesktop() {
		if (!desktopBound) return;
		const rail = document.getElementById('signal-rail');
		if (rail) {
			rail.removeEventListener('wheel', onWheel);
			rail.removeEventListener('pointerdown', onPointerDown);
			rail.removeEventListener('pointermove', onPointerMove);
			rail.removeEventListener('pointerup', onPointerUp);
			rail.removeEventListener('pointercancel', onPointerUp);
		}
		desktopBound = false;
	}

	function syncDesktopBinding() {
		if (isDesktop()) bindDesktop();
		else unbindDesktop();
		if (catalog && state.status === 'ready') observeEras();
	}

	function bind() {
		const form = document.getElementById('signal-filters');
		if (form) {
			form.addEventListener('submit', function (event) {
				event.preventDefault();
			});
		}

		const theme = document.getElementById('signal-theme');
		if (theme) {
			theme.addEventListener('change', function () {
				dispatch({ type: 'SET_THEME', theme: theme.value || null });
			});
		}

		document.querySelectorAll('.signal-source').forEach(function (button) {
			button.addEventListener('click', function () {
				dispatch({ type: 'SET_SOURCE', source: button.getAttribute('data-source') });
			});
		});

		const search = document.getElementById('signal-search');
		if (search) {
			search.addEventListener('input', function () {
				dispatch({ type: 'SET_QUERY', query: search.value });
			});
		}

		document.addEventListener('click', function (event) {
			if (suppressClick) {
				suppressClick = false;
				event.preventDefault();
				event.stopPropagation();
				return;
			}

			const cite = event.target.closest('.signal-cite, .signal-item');
			if (cite) {
				const itemId = cite.getAttribute('data-item-id');
				drawerOpener = cite.classList.contains('signal-cite')
					? '.signal-cite[data-item-id="' + itemId + '"]'
					: '.signal-item[data-item-id="' + itemId + '"]';
				dispatch({ type: 'OPEN_DRAWER', itemId: itemId });
				return;
			}

			const more = event.target.closest('.signal-more-milestones');
			if (more) {
				dispatch({ type: 'TOGGLE_MILESTONES', eraId: more.getAttribute('data-era-id') });
				return;
			}

			const receipts = event.target.closest('.signal-receipts-toggle');
			if (receipts) {
				dispatch({ type: 'TOGGLE_RECEIPTS', eraId: receipts.getAttribute('data-era-id') });
				return;
			}

			const momentum = event.target.closest('.signal-momentum-era, .signal-scrubber-era');
			if (momentum) {
				dispatch({ type: 'SCRUB_ERA', eraId: momentum.getAttribute('data-era-id') });
				return;
			}

			if (event.target.closest('.signal-transcript-toggle')) {
				dispatch({ type: 'TOGGLE_TRANSCRIPT' });
				return;
			}

			if (event.target.closest('.signal-drawer-close') || event.target.closest('.signal-drawer-backdrop')) {
				dispatch({ type: 'CLOSE_DRAWER' });
			}
		});

		document.addEventListener('keydown', onKeyDown);
		window.matchMedia(DESKTOP_QUERY).addEventListener('change', syncDesktopBinding);
		syncDesktopBinding();
	}

	async function boot() {
		state = Object.assign({}, state, { status: 'loading' });
		renderStatus(state);
		try {
			catalog = await loadCatalog();
			dispatch({ type: 'LOAD_OK' });
		} catch (error) {
			dispatch({ type: 'LOAD_FAIL' });
		}
		bind();
	}

	window.SiteSignal = { boot: boot };
})();
