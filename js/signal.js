(function () {
	const DESKTOP_QUERY = '(min-width: 1024px)';
	const READ_WPM = 250;
	const CLUSTER_MIN = 4;
	const USAGE_RE = /usage|super plan|subscription|grok bot|\bbot\b/i;

	let catalog = null;
	let state = emptyState();
	let lastAction = null;
	let drawerOpener = null;
	let observer = null;
	let eraRatios = {};
	let desktopBound = false;
	let drag = null;
	let suppressClick = false;
	let previewItemId = null;
	let previewLocked = false;
	let glide = { target: 0, raf: 0 };
	let applyingUrl = false;
	let sheetDrag = null;
	let citeCursor = -1;

	function emptyState() {
		return {
			status: 'loading',
			theme: null,
			source: 'all',
			query: '',
			eraId: 'era-1',
			drawerItemId: null,
			transcriptOpen: false,
			openReceipts: {},
			openClusters: {},
			eraSheetOpen: false,
		};
	}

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

	function oneLine(value) {
		return text(value).replace(/\s+/g, ' ').trim();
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
				return Object.assign({}, current, { eraId: action.eraId, eraSheetOpen: false });
			case 'OPEN_DRAWER':
				return Object.assign({}, current, {
					drawerItemId: action.itemId,
					transcriptOpen: false,
					eraSheetOpen: false,
				});
			case 'CLOSE_DRAWER':
				return Object.assign({}, current, {
					drawerItemId: null,
					transcriptOpen: false,
				});
			case 'TOGGLE_TRANSCRIPT':
				if (!current.drawerItemId) return current;
				return Object.assign({}, current, { transcriptOpen: !current.transcriptOpen });
			case 'TOGGLE_RECEIPTS': {
				const next = Object.assign({}, current.openReceipts);
				next[action.eraId] = !next[action.eraId];
				return Object.assign({}, current, { openReceipts: next });
			}
			case 'TOGGLE_CLUSTER': {
				const next = Object.assign({}, current.openClusters);
				next[action.clusterId] = !next[action.clusterId];
				return Object.assign({}, current, { openClusters: next });
			}
			case 'OPEN_ERA_SHEET':
				return Object.assign({}, current, { eraSheetOpen: true });
			case 'CLOSE_ERA_SHEET':
				return Object.assign({}, current, { eraSheetOpen: false });
			case 'APPLY_URL':
				return Object.assign({}, current, action.state);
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

	function topicKey(item) {
		const hay = [item.text, item.takeaway, item.keyQuote, item.transcriptExcerpt].join(' ');
		if (USAGE_RE.test(hay) && (item.themes || []).indexOf('business-impact') !== -1) {
			return 'usage-limits';
		}
		return (item.themes && item.themes[0]) || 'note';
	}

	function topicLabel(key) {
		if (key === 'usage-limits') return 'Grok Bot usage limits';
		const theme = catalog.themeBySlug[key];
		return theme ? theme.label : 'related posts';
	}

	function shortDate(iso) {
		const parts = String(iso || '').split('-');
		if (parts.length < 3) return iso || '';
		const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		return months[Number(parts[1]) - 1] + ' ' + Number(parts[2]);
	}

	function clusterMilestones(era, items) {
		const clusters = [];
		let i = 0;
		while (i < items.length) {
			const start = items[i];
			const key = topicKey(start);
			let j = i + 1;
			let skips = 0;
			while (j < items.length) {
				const nextKey = topicKey(items[j]);
				if (nextKey === key) {
					j += 1;
					skips = 0;
					continue;
				}
				if (skips === 0 && j + 1 < items.length && topicKey(items[j + 1]) === key) {
					const span = daySpan(start.date, items[j + 1].date);
					if (span <= 6) {
						skips = 1;
						j += 1;
						continue;
					}
				}
				break;
			}
			const group = items.slice(i, j);
			const span = daySpan(group[0].date, group[group.length - 1].date);
			if (group.length >= CLUSTER_MIN && span <= 8) {
				clusters.push({
					id: era.id + '-cluster-' + group[0].id,
					topic: key,
					label:
						shortDate(group[0].date) +
						'–' +
						shortDate(group[group.length - 1].date) +
						' · ' +
						group.length +
						' posts on ' +
						topicLabel(key),
					items: group,
				});
				i = j;
			} else {
				clusters.push({ id: start.id, topic: key, items: [start], single: true });
				i += 1;
			}
		}
		return clusters;
	}

	function daySpan(a, b) {
		const ms = Date.parse(b) - Date.parse(a);
		return Math.abs(ms) / 86400000;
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
				return {
					era: era,
					bookmarks: bookmarks,
					milestones: milestones,
					clusters: clusterMilestones(era, milestones),
				};
			}),
		};
	}

	function videoDuration(item) {
		const videos = item.videos || [];
		for (let i = 0; i < videos.length; i += 1) {
			if (videos[i] && videos[i].durationSec) return videos[i].durationSec;
		}
		return 0;
	}

	function formatDuration(sec) {
		const total = Math.max(0, Math.round(Number(sec) || 0));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const seconds = total % 60;
		if (hours) return hours + 'h ' + minutes + 'm';
		if (minutes) return minutes + 'm ' + seconds + 's';
		return seconds + 's';
	}

	function videoBadge(item) {
		if (item.transcriptStatus !== 'done') return '';
		const dur = videoDuration(item);
		const time = dur ? formatDuration(dur) + ' video' : 'Video';
		return time + ' · Transcribed';
	}

	function synopsisWordCount(eras) {
		let words = 0;
		eras.forEach(function (era) {
			(era.synopsisParagraphs || []).forEach(function (paragraph) {
				words += String(paragraph).split(/\s+/).filter(Boolean).length;
			});
		});
		return words;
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

		const words = synopsisWordCount(eras);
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
			receiptCount: items.length,
			readMinutes: Math.max(1, Math.round(words / READ_WPM)),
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
				const item = catalog.itemsById[itemId];
				const dim = state.theme && !(item.themes || []).includes(state.theme) ? ' is-dimmed' : '';
				return (
					'<button type="button" class="signal-cite' +
					dim +
					'" data-item-id="' +
					escapeHtml(itemId) +
					'" data-era-id="' +
					escapeHtml(era.id) +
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

	function renderItem(item, track, className) {
		const themes = (item.themes || []).join(' ');
		const dim = state.theme && !(item.themes || []).includes(state.theme) ? ' is-dimmed' : '';
		const badge = videoBadge(item);
		return (
			'<button type="button" class="' +
			className +
			dim +
			'" data-item-id="' +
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
			(badge ? '<span class="signal-video-badge">' + escapeHtml(badge) + '</span>' : '') +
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
					return renderItem(item, track, 'signal-item');
				})
				.join('') +
			'</div>'
		);
	}

	function renderSpine(entry, current) {
		if (!entry.clusters.length) {
			const emptyOpen = isDesktop() || !!current.openReceipts[entry.era.id];
			return (
				'<div class="signal-spine' +
				(emptyOpen ? ' is-open' : '') +
				'"><p class="signal-empty">No matching posts in this era.</p></div>'
			);
		}
		const bits = entry.clusters
			.map(function (cluster) {
				if (cluster.single) {
					return renderItem(cluster.items[0], 'milestone', 'signal-spine-item');
				}
				const open = !!current.openClusters[cluster.id];
				let html =
					'<button type="button" class="signal-cluster" data-cluster-id="' +
					escapeHtml(cluster.id) +
					'" aria-expanded="' +
					(open ? 'true' : 'false') +
					'">' +
					escapeHtml(cluster.label) +
					'</button>';
				if (open) {
					html +=
						'<div class="signal-cluster-posts">' +
						cluster.items
							.map(function (item) {
								return renderItem(item, 'milestone', 'signal-spine-item');
							})
							.join('') +
						'</div>';
				}
				return html;
			})
			.join('');
		const open = isDesktop() || !!current.openReceipts[entry.era.id];
		return (
			'<div class="signal-spine' +
			(open ? ' is-open' : '') +
			'">' +
			'<h3 class="signal-spine-heading">What I posted</h3>' +
			'<div class="signal-spine-list">' +
			bits +
			'</div></div>'
		);
	}

	function receiptsLabel(entry) {
		const saves = entry.bookmarks.length;
		const posts = entry.milestones.length;
		const saveText = saves === 1 ? '1 saved post' : saves + ' saved posts';
		const postText = posts === 1 ? '1 milestone' : posts + ' milestones';
		return saveText + ' · ' + postText;
	}

	function eraHasTheme(entry, theme) {
		if (!theme) return true;
		const counts = entry.era.themeCounts || {};
		if (counts[theme]) return true;
		return entry.bookmarks.concat(entry.milestones).some(function (item) {
			return (item.themes || []).includes(theme);
		});
	}

	function renderEra(entry, current) {
		const era = entry.era;
		const receiptsOpen = isDesktop() || !!current.openReceipts[era.id];
		const bothEmpty = !entry.bookmarks.length && !entry.milestones.length;
		const dim = current.theme && !eraHasTheme(entry, current.theme) ? ' is-dimmed' : '';
		let saved = renderTrack('Saved', entry.bookmarks, 'bookmark');
		if (!entry.bookmarks.length && current.source !== 'posts') {
			saved = '<p class="signal-empty">No matching saves.</p>';
		}

		return (
			'<article class="signal-era' +
			dim +
			'" data-era-id="' +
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
			'<div class="signal-era-plane-read">' +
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
			escapeHtml(receiptsLabel(entry)) +
			'</button>' +
			'</div>' +
			'<div class="signal-receipts' +
			(receiptsOpen ? ' is-open' : '') +
			'">' +
			saved +
			(bothEmpty ? '<p class="signal-empty">No matching saves or posts.</p>' : '') +
			'</div>' +
			'</div>' +
			renderSpine(entry, current) +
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
							'<button type="button" class="signal-momentum-bar' +
							active +
							'" data-theme="' +
							escapeHtml(theme.slug) +
							'" aria-pressed="' +
							(current.theme === theme.slug ? 'true' : 'false') +
							'" aria-label="' +
							escapeHtml(theme.label) +
							'" style="' +
							style +
							'"></button>'
						);
					})
					.join('');
				return (
					'<div class="signal-momentum-era" data-era-id="' +
					escapeHtml(era.id) +
					'">' +
					'<div class="signal-momentum-bars">' +
					bars +
					'</div>' +
					'<button type="button" class="signal-momentum-label" data-era-id="' +
					escapeHtml(era.id) +
					'">' +
					escapeHtml(text(era.dateLabel)) +
					'</button>' +
					'</div>'
				);
			})
			.join('');
	}

	function renderFilters(current) {
		const pills = document.getElementById('signal-theme-pills');
		if (pills) {
			const buttons = [{ slug: '', label: 'All' }].concat(catalog.themes);
			pills.innerHTML = buttons
				.map(function (theme) {
					const pressed = (current.theme || '') === theme.slug;
					return (
						'<button type="button" class="signal-theme-pill" data-theme="' +
						escapeHtml(theme.slug) +
						'" aria-pressed="' +
						(pressed ? 'true' : 'false') +
						'">' +
						escapeHtml(theme.label) +
						'</button>'
					);
				})
				.join('');
		}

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

	function renderHeroMeta() {
		const meta = document.getElementById('signal-meta');
		if (!meta || !catalog) return;
		meta.textContent =
			catalog.eras.length +
			' eras · ' +
			catalog.receiptCount +
			' receipts · ~' +
			catalog.readMinutes +
			' min read';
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

	function eraWeight(era) {
		const start = Date.parse(era.startDate);
		const end = Date.parse(era.endDate);
		return Math.max(1, (end - start) / 86400000 + 1);
	}

	function renderScrubber(current) {
		const root = document.getElementById('signal-scrubber');
		if (!root) return;
		if (!isDesktop()) {
			root.hidden = true;
			root.innerHTML = '';
			return;
		}
		root.hidden = false;
		const total = catalog.eras.reduce(function (sum, era) {
			return sum + eraWeight(era);
		}, 0);
		const segments = catalog.eras
			.map(function (era) {
				const width = (eraWeight(era) / total) * 100;
				const start = Date.parse(era.startDate);
				const end = Date.parse(era.endDate);
				const span = Math.max(1, end - start);
				const ticks = resolveIds(era.milestoneIds || [])
					.map(function (item) {
						const t = Date.parse(item.publishedAt || item.date);
						const left = Math.min(96, Math.max(4, ((t - start) / span) * 100));
						return (
							'<span class="signal-scrubber-tick" style="left:' +
							left +
							'%" title="' +
							escapeHtml(item.date) +
							'"></span>'
						);
					})
					.join('');
				return (
					'<div class="signal-scrubber-era" data-era-id="' +
					escapeHtml(era.id) +
					'" style="width:' +
					width +
					'%">' +
					ticks +
					'</div>'
				);
			})
			.join('');
		root.innerHTML =
			'<div class="signal-scrubber-track" id="signal-scrubber-track">' +
			segments +
			'<button type="button" class="signal-scrubber-thumb" id="signal-scrubber-thumb" aria-label="Timeline position"></button>' +
			'</div>';
		paintScrubberThumb();
		paintEraHighlight();
	}

	function paintScrubberThumb() {
		const rail = document.getElementById('signal-rail');
		const thumb = document.getElementById('signal-scrubber-thumb');
		if (!rail || !thumb) return;
		const max = Math.max(1, rail.scrollWidth - rail.clientWidth);
		const ratio = rail.scrollLeft / max;
		thumb.style.left = ratio * 100 + '%';
	}

	function drawerItemsFor(itemId) {
		const item = catalog.itemsById[itemId];
		if (!item) return [];
		const era = catalog.erasById[item.eraId] || catalog.erasById[state.eraId];
		if (!era) return [item];
		const view = deriveView(state, catalog).eras.find(function (entry) {
			return entry.era.id === era.id;
		});
		if (!view) return [item];
		return view.bookmarks.concat(view.milestones);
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
			(videoBadge(item) ? ' · ' + escapeHtml(videoBadge(item)) : '') +
			'</p>' +
			'<h2 class="signal-drawer-title" id="signal-drawer-title">' +
			escapeHtml(text(item.authorName)) +
			' <span>@' +
			escapeHtml(text(item.authorHandle)) +
			'</span></h2>';

		if (item.transcriptStatus === 'done' && (item.transcriptExcerpt || item.transcriptFull)) {
			html +=
				'<div class="signal-key-moment">' +
				'<p class="signal-key-moment-label">Key moment</p>' +
				'<p class="signal-key-moment-quote">' +
				escapeHtml(item.transcriptExcerpt || item.takeaway || item.keyQuote || '') +
				'</p></div>';
		} else if (item.keyQuote) {
			html += '<p class="signal-drawer-quote">' + escapeHtml(item.keyQuote) + '</p>';
		}
		if (item.text) {
			html += '<p class="signal-drawer-text">' + escapeHtml(item.text) + '</p>';
		}
		if (item.takeaway) {
			html += '<p class="signal-drawer-takeaway">' + escapeHtml(item.takeaway) + '</p>';
		}
		if (item.transcriptExcerpt && item.transcriptStatus !== 'done') {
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

	function renderEraPill(current) {
		const pill = document.getElementById('signal-era-pill');
		if (!pill) return;
		if (isDesktop() || current.status !== 'ready') {
			pill.hidden = true;
			return;
		}
		const hero = document.querySelector('.signal-hero');
		const show = window.scrollY > (hero ? hero.offsetTop + hero.offsetHeight - 12 : 120);
		if (!show) {
			pill.hidden = true;
			return;
		}
		const era = catalog.erasById[current.eraId] || catalog.eras[0];
		pill.hidden = false;
		const title = document.getElementById('signal-era-pill-title');
		const date = document.getElementById('signal-era-pill-date');
		if (title) title.textContent = era.title;
		if (date) date.textContent = era.dateLabel;
		paintEraProgress();
	}

	function paintEraProgress() {
		const bar = document.getElementById('signal-era-pill-progress');
		if (!bar || !catalog) return;
		const index = Math.max(0, eraIndex(state.eraId));
		const eraEl = document.querySelector('.signal-era[data-era-id="' + state.eraId + '"]');
		let intra = 0;
		if (eraEl) {
			const rect = eraEl.getBoundingClientRect();
			const height = Math.max(1, eraEl.offsetHeight);
			intra = Math.min(1, Math.max(0, -rect.top / height));
		}
		bar.style.width = ((index + intra) / catalog.eras.length) * 100 + '%';
	}

	function renderEraSheet(current) {
		const sheet = document.getElementById('signal-era-sheet');
		const list = document.getElementById('signal-era-sheet-list');
		if (!sheet || !list) return;
		if (!current.eraSheetOpen || isDesktop()) {
			sheet.hidden = true;
			return;
		}
		sheet.hidden = false;
		list.innerHTML = catalog.eras
			.map(function (era) {
				return (
					'<button type="button" class="signal-era-sheet-item" data-era-id="' +
					escapeHtml(era.id) +
					'" aria-current="' +
					(era.id === current.eraId ? 'true' : 'false') +
					'">' +
					'<span class="signal-era-sheet-item-title">' +
					escapeHtml(era.title) +
					'</span>' +
					'<span class="signal-era-sheet-item-date">' +
					escapeHtml(era.dateLabel) +
					'</span></button>'
				);
			})
			.join('');
	}

	function hidePreview() {
		const preview = document.getElementById('signal-preview');
		if (preview) preview.hidden = true;
		previewItemId = null;
	}

	function showPreview(itemId, anchor) {
		if (!isDesktop() || state.drawerItemId) return;
		const item = catalog.itemsById[itemId];
		const preview = document.getElementById('signal-preview');
		if (!item || !preview || !anchor) return;
		previewItemId = itemId;
		preview.hidden = false;
		preview.innerHTML =
			'<p class="signal-preview-handle">@' +
			escapeHtml(text(item.authorHandle)) +
			'</p>' +
			'<p class="signal-preview-takeaway">' +
			escapeHtml(oneLine(text(item.takeaway) || text(item.keyQuote) || text(item.text))) +
			'</p>' +
			'<p class="signal-preview-quote">' +
			escapeHtml(oneLine(text(item.keyQuote) || text(item.transcriptExcerpt) || '')) +
			'</p>';
		const rect = anchor.getBoundingClientRect();
		const width = preview.offsetWidth;
		const height = preview.offsetHeight;
		let left = rect.left;
		let top = rect.bottom + 8;
		if (left + width > window.innerWidth - 12) left = window.innerWidth - width - 12;
		if (left < 12) left = 12;
		if (top + height > window.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
		preview.style.left = left + 'px';
		preview.style.top = top + 'px';
	}

	function paintEraHighlight() {
		document.querySelectorAll('.signal-era').forEach(function (era) {
			era.classList.toggle('is-current', era.getAttribute('data-era-id') === state.eraId);
		});
		document.querySelectorAll('.signal-momentum-era, .signal-scrubber-era').forEach(function (node) {
			if (node.getAttribute('data-era-id') === state.eraId) {
				node.setAttribute('aria-current', 'true');
			} else {
				node.removeAttribute('aria-current');
			}
		});
		document.querySelectorAll('.signal-cite').forEach(function (cite) {
			cite.classList.toggle('is-active', cite.getAttribute('data-item-id') === state.drawerItemId);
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
			rail.scrollTo({ left: era.offsetLeft, behavior: 'smooth' });
			glide.target = era.offsetLeft;
		} else {
			era.scrollIntoView({ block: 'start', behavior: 'smooth' });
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
				threshold: isDesktop() ? [0.35, 0.55, 0.75] : [0.25, 0.4, 0.6],
			}
		);

		eras.forEach(function (era) {
			observer.observe(era);
		});
	}

	function render(current, cat) {
		renderStatus(current);
		if (current.status !== 'ready' || !cat) return;

		renderHeroMeta();
		renderMomentum(current);
		renderFilters(current);

		const rail = document.getElementById('signal-rail');
		const previousScroll = rail ? rail.scrollLeft : 0;
		renderRail(current, deriveView(current, cat));
		if (rail && lastAction !== 'SCRUB_ERA') rail.scrollLeft = previousScroll;

		renderScrubber(current);
		renderDrawer(current);
		renderEraPill(current);
		renderEraSheet(current);
		paintEraHighlight();
		observeEras();

		const generated = document.getElementById('signal-generated');
		if (generated && cat.generatedAt) {
			generated.textContent = 'Updated ' + String(cat.generatedAt).slice(0, 10) + '.';
		}

		const deepLinked = !!(window.location.hash || new URLSearchParams(window.location.search).get('item'));
		if (lastAction === 'SCRUB_ERA' || lastAction === 'APPLY_URL' || (lastAction === 'LOAD_OK' && deepLinked)) {
			scrollEraIntoView(current.eraId);
		}

		if (current.drawerItemId) {
			hidePreview();
			const close = document.querySelector('.signal-drawer-close');
			if (close) close.focus();
		} else if (drawerOpener) {
			const restored = document.querySelector(drawerOpener);
			if (restored) restored.focus();
			drawerOpener = null;
		}
	}

	function urlState() {
		const params = new URLSearchParams(window.location.search);
		const hash = (window.location.hash || '').replace(/^#/, '');
		const theme = params.get('theme');
		const item = params.get('item');
		const eraFromHash = catalog && catalog.erasById[hash] ? hash : null;
		return {
			theme: theme && catalog.themeBySlug[theme] ? theme : null,
			eraId: eraFromHash || state.eraId,
			drawerItemId: item && catalog.itemsById[item] ? item : null,
		};
	}

	function writeUrl(push) {
		if (applyingUrl || !catalog) return;
		const url = new URL(window.location.href);
		if (state.theme) url.searchParams.set('theme', state.theme);
		else url.searchParams.delete('theme');
		if (state.drawerItemId) url.searchParams.set('item', state.drawerItemId);
		else url.searchParams.delete('item');
		url.hash = state.eraId ? '#' + state.eraId : '';
		const next = url.pathname + url.search + url.hash;
		const current = window.location.pathname + window.location.search + window.location.hash;
		if (next === current) return;
		if (push) history.pushState({ signal: true, item: !!state.drawerItemId }, '', next);
		else history.replaceState({ signal: true, item: !!state.drawerItemId }, '', next);
	}

	function applyUrl() {
		if (!catalog) return;
		applyingUrl = true;
		const parsed = urlState();
		state = reduce(state, {
			type: 'APPLY_URL',
			state: {
				theme: parsed.theme,
				eraId: parsed.eraId || state.eraId,
				drawerItemId: parsed.drawerItemId,
				transcriptOpen: false,
				eraSheetOpen: false,
			},
		});
		lastAction = 'APPLY_URL';
		render(state, catalog);
		applyingUrl = false;
	}

	function dispatch(action) {
		lastAction = action.type;
		if (action.type === 'SYNC_ERA') {
			state = reduce(state, action);
			paintEraHighlight();
			renderEraPill(state);
			writeUrl(false);
			return;
		}
		const prevItem = state.drawerItemId;
		state = reduce(state, action);
		render(state, catalog);
		if (action.type === 'OPEN_DRAWER' && !prevItem) writeUrl(true);
		else if (action.type !== 'LOAD_OK' && action.type !== 'LOAD_FAIL') writeUrl(false);
	}

	function eraIndex(eraId) {
		return catalog.eras.findIndex(function (era) {
			return era.id === eraId;
		});
	}

	function innerScroller(target) {
		return target.closest('.signal-era-copy, .signal-receipts, .signal-spine, .signal-era-plane-read');
	}

	function canScrollY(node, deltaY) {
		if (!node) return false;
		const canUp = node.scrollTop > 0;
		const canDown = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
		if (deltaY < 0 && canUp) return true;
		if (deltaY > 0 && canDown) return true;
		return false;
	}

	function stepGlide() {
		const rail = document.getElementById('signal-rail');
		if (!rail) {
			glide.raf = 0;
			return;
		}
		const delta = glide.target - rail.scrollLeft;
		if (Math.abs(delta) < 0.4) {
			rail.scrollLeft = glide.target;
			rail.classList.remove('is-gliding');
			glide.raf = 0;
			paintScrubberThumb();
			return;
		}
		rail.scrollLeft += delta * 0.22;
		paintScrubberThumb();
		glide.raf = requestAnimationFrame(stepGlide);
	}

	function onWheel(event) {
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		const scroller = innerScroller(event.target);
		if (canScrollY(scroller, event.deltaY)) return;
		if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
			const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
			glide.target = Math.min(max, Math.max(0, (glide.raf ? glide.target : rail.scrollLeft) + event.deltaY));
			rail.classList.add('is-gliding');
			if (!glide.raf) glide.raf = requestAnimationFrame(stepGlide);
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
		glide.target = rail.scrollLeft;
		paintScrubberThumb();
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

	function onRailScroll() {
		paintScrubberThumb();
	}

	function jumpRailToRatio(ratio) {
		const rail = document.getElementById('signal-rail');
		if (!rail) return;
		const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
		rail.scrollLeft = Math.min(max, Math.max(0, ratio * max));
		glide.target = rail.scrollLeft;
		paintScrubberThumb();
	}

	function onScrubberPointer(event) {
		const track = document.getElementById('signal-scrubber-track');
		if (!track) return;
		const rect = track.getBoundingClientRect();
		const ratio = (event.clientX - rect.left) / Math.max(1, rect.width);
		jumpRailToRatio(ratio);
	}

	function activeCiteButtons() {
		const era = document.querySelector('.signal-era[data-era-id="' + state.eraId + '"]');
		if (!era) return [];
		return Array.prototype.slice.call(era.querySelectorAll('.signal-cite, .signal-item, .signal-spine-item'));
	}

	function stepCite(delta) {
		const buttons = activeCiteButtons();
		if (!buttons.length) return;
		citeCursor = Math.min(buttons.length - 1, Math.max(0, citeCursor + delta));
		const button = buttons[citeCursor];
		button.focus();
		if (isDesktop()) showPreview(button.getAttribute('data-item-id'), button);
	}

	function onKeyDown(event) {
		if (event.key === 'Escape') {
			if (state.drawerItemId) {
				event.preventDefault();
				closeDrawer();
				return;
			}
			if (state.eraSheetOpen) {
				event.preventDefault();
				dispatch({ type: 'CLOSE_ERA_SHEET' });
				return;
			}
			if (previewItemId) {
				hidePreview();
				previewLocked = false;
			}
			return;
		}
		const tag = (event.target && event.target.tagName) || '';
		const typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
		if (event.key === '/' && !typing) {
			event.preventDefault();
			const search = document.getElementById('signal-search');
			if (search) search.focus();
			return;
		}
		if (typing || !catalog) return;
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const index = eraIndex(state.eraId);
			const next = event.key === 'ArrowRight' ? index + 1 : index - 1;
			if (next < 0 || next >= catalog.eras.length) return;
			event.preventDefault();
			citeCursor = -1;
			dispatch({ type: 'SCRUB_ERA', eraId: catalog.eras[next].id });
			return;
		}
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault();
			stepCite(event.key === 'ArrowDown' ? 1 : -1);
		}
	}

	function closeDrawer() {
		if (history.state && history.state.signal && history.state.item) {
			history.back();
			return;
		}
		dispatch({ type: 'CLOSE_DRAWER' });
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
		rail.addEventListener('scroll', onRailScroll);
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
			rail.removeEventListener('scroll', onRailScroll);
		}
		desktopBound = false;
	}

	function syncDesktopBinding() {
		if (isDesktop()) bindDesktop();
		else unbindDesktop();
		if (catalog && state.status === 'ready') {
			observeEras();
			renderScrubber(state);
			renderEraPill(state);
		}
	}

	function stepDrawer(delta) {
		if (!state.drawerItemId) return;
		const items = drawerItemsFor(state.drawerItemId);
		const index = items.findIndex(function (item) {
			return item.id === state.drawerItemId;
		});
		const next = items[index + delta];
		if (!next) return;
		dispatch({ type: 'OPEN_DRAWER', itemId: next.id });
	}

	function bindSheetGestures(panel, onDismiss, onSwipeX) {
		if (!panel) return;
		panel.addEventListener('pointerdown', function (event) {
			if (event.target.closest('button, a, input')) return;
			sheetDrag = {
				id: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				panel: panel,
			};
		});
		panel.addEventListener('pointerup', function (event) {
			if (!sheetDrag || sheetDrag.id !== event.pointerId) return;
			const dx = event.clientX - sheetDrag.x;
			const dy = event.clientY - sheetDrag.y;
			sheetDrag = null;
			if (dy > 70 && Math.abs(dy) > Math.abs(dx)) {
				onDismiss();
				return;
			}
			if (onSwipeX && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
				onSwipeX(dx < 0 ? 1 : -1);
			}
		});
	}

	function bind() {
		const form = document.getElementById('signal-filters');
		if (form) {
			form.addEventListener('submit', function (event) {
				event.preventDefault();
			});
		}

		const search = document.getElementById('signal-search');
		if (search) {
			search.addEventListener('input', function () {
				dispatch({ type: 'SET_QUERY', query: search.value });
			});
		}

		document.querySelectorAll('.signal-source').forEach(function (button) {
			button.addEventListener('click', function () {
				dispatch({ type: 'SET_SOURCE', source: button.getAttribute('data-source') });
			});
		});

		const jump = document.getElementById('signal-jump-latest');
		if (jump) {
			jump.addEventListener('click', function () {
				const last = catalog.eras[catalog.eras.length - 1];
				dispatch({ type: 'SCRUB_ERA', eraId: last.id });
			});
		}

		document.addEventListener('click', function (event) {
			if (suppressClick) {
				suppressClick = false;
				event.preventDefault();
				event.stopPropagation();
				return;
			}

			const themeBar = event.target.closest('.signal-momentum-bar, .signal-theme-pill');
			if (themeBar) {
				const slug = themeBar.getAttribute('data-theme') || null;
				dispatch({ type: 'SET_THEME', theme: state.theme === slug ? null : slug });
				return;
			}

			const cite = event.target.closest('.signal-cite, .signal-item, .signal-spine-item');
			if (cite) {
				const itemId = cite.getAttribute('data-item-id');
				drawerOpener = cite.classList.contains('signal-cite')
					? '.signal-cite[data-item-id="' + itemId + '"]'
					: '[data-item-id="' + itemId + '"]';
				previewLocked = true;
				dispatch({ type: 'OPEN_DRAWER', itemId: itemId });
				return;
			}

			const cluster = event.target.closest('.signal-cluster');
			if (cluster) {
				dispatch({ type: 'TOGGLE_CLUSTER', clusterId: cluster.getAttribute('data-cluster-id') });
				return;
			}

			const receipts = event.target.closest('.signal-receipts-toggle');
			if (receipts) {
				dispatch({ type: 'TOGGLE_RECEIPTS', eraId: receipts.getAttribute('data-era-id') });
				return;
			}

			const momentum = event.target.closest('.signal-momentum-label, .signal-momentum-era, .signal-era-sheet-item');
			if (momentum && momentum.getAttribute('data-era-id')) {
				dispatch({ type: 'SCRUB_ERA', eraId: momentum.getAttribute('data-era-id') });
				return;
			}

			if (event.target.closest('.signal-era-pill-btn')) {
				dispatch({ type: 'OPEN_ERA_SHEET' });
				return;
			}

			if (event.target.closest('.signal-transcript-toggle')) {
				dispatch({ type: 'TOGGLE_TRANSCRIPT' });
				return;
			}

			if (event.target.closest('.signal-drawer-prev')) {
				stepDrawer(-1);
				return;
			}
			if (event.target.closest('.signal-drawer-next')) {
				stepDrawer(1);
				return;
			}

			if (event.target.closest('.signal-drawer-close') || event.target.closest('.signal-drawer-backdrop')) {
				closeDrawer();
				return;
			}

			if (event.target.closest('.signal-era-sheet-backdrop')) {
				dispatch({ type: 'CLOSE_ERA_SHEET' });
			}
		});

		document.addEventListener('mouseover', function (event) {
			if (!isDesktop()) return;
			const cite = event.target.closest('.signal-cite');
			if (cite) showPreview(cite.getAttribute('data-item-id'), cite);
		});
		document.addEventListener('mouseout', function (event) {
			if (!isDesktop() || previewLocked) return;
			const cite = event.target.closest('.signal-cite');
			if (cite && !cite.contains(event.relatedTarget)) hidePreview();
		});
		document.addEventListener('focusin', function (event) {
			if (!isDesktop()) return;
			const cite = event.target.closest('.signal-cite');
			if (cite) showPreview(cite.getAttribute('data-item-id'), cite);
		});
		document.addEventListener('focusout', function (event) {
			if (!isDesktop() || state.drawerItemId) return;
			const cite = event.target.closest('.signal-cite');
			if (cite) hidePreview();
		});

		const scrubber = document.getElementById('signal-scrubber');
		if (scrubber) {
			let scrubbing = false;
			scrubber.addEventListener('pointerdown', function (event) {
				scrubbing = true;
				scrubber.setPointerCapture(event.pointerId);
				onScrubberPointer(event);
			});
			scrubber.addEventListener('pointermove', function (event) {
				if (scrubbing) onScrubberPointer(event);
			});
			scrubber.addEventListener('pointerup', function () {
				scrubbing = false;
			});
		}

		bindSheetGestures(document.querySelector('.signal-drawer-panel'), closeDrawer, stepDrawer);
		bindSheetGestures(
			document.querySelector('.signal-era-sheet-panel'),
			function () {
				dispatch({ type: 'CLOSE_ERA_SHEET' });
			},
			null
		);

		document.addEventListener('keydown', onKeyDown);
		window.addEventListener('popstate', applyUrl);
		window.addEventListener(
			'scroll',
			function () {
				paintEraProgress();
				if (!isDesktop() && catalog && state.status === 'ready') renderEraPill(state);
			},
			{ passive: true }
		);
		window.matchMedia(DESKTOP_QUERY).addEventListener('change', syncDesktopBinding);
		syncDesktopBinding();
	}

	async function boot() {
		state = emptyState();
		state.status = 'loading';
		renderStatus(state);
		try {
			catalog = await loadCatalog();
			const parsed = urlState();
			state = Object.assign({}, state, {
				theme: parsed.theme,
				eraId: parsed.eraId || catalog.eras[0].id,
				drawerItemId: parsed.drawerItemId,
			});
			dispatch({ type: 'LOAD_OK' });
			writeUrl(false);
			if (state.drawerItemId) {
				history.replaceState({ signal: true, item: true }, '', window.location.href);
			}
		} catch (error) {
			dispatch({ type: 'LOAD_FAIL' });
		}
		bind();
	}

	window.SiteSignal = { boot: boot };
})();
