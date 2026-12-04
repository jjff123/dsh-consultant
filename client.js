/**
 * Consultant row for the composer's model menu.
 *
 * Adds two things next to the model picker: a switch that turns the advisor on
 * or off for this profile, and a compact model picker for the advisor's own
 * route. Both write the plugin's own settings namespace, so the choice survives
 * restarts and reaches the host without reloading the plugin.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-consultant',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    } catch {
      primitives = null
    }

    /** Host settings namespace owned by the consultant plugin. */
    const NS = 'consultant'

    const zh = /^zh\b/i.test(String((typeof navigator === 'object' && navigator && navigator.language) || ''))

    const TEXT = {
      label: zh ? '咨询顾问' : 'Consultant',
      follow: zh ? '跟随会话模型' : 'Follow session model',
      pick: zh ? '选择顾问使用的模型' : 'Model used by the advisor',
      hint: zh ? '在模型菜单里开关顾问，或单独指定它的模型' : 'Toggle the advisor and pick its model here',
      failed: zh ? '保存失败：' : 'Save failed: ',
      empty: zh ? '没有可用模型' : 'No models available',
      noNamespace: zh ? '未找到顾问设置节点' : 'Advisor settings node not found',
    }

    const SETTINGS_ERROR = zh ? '设置读取失败：' : 'Settings read failed: '

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 10px' },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
      left: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
      label: { fontSize: 12, opacity: 0.9, color: 'inherit' },
      picker: {
        display: 'flex', alignItems: 'center', gap: 4, maxWidth: 230, padding: '2px 6px',
        background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,0.28)',
        borderRadius: 6, fontSize: 11, opacity: 0.85, cursor: 'pointer', textAlign: 'left',
      },
      caret: { opacity: 0.5, fontSize: 10, marginLeft: 'auto' },
      list: {
        display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 176, overflowY: 'auto',
        border: '1px solid rgba(127,127,127,0.22)', borderRadius: 6, padding: 4,
      },
      group: { fontSize: 10, opacity: 0.55, padding: '4px 6px 2px', textTransform: 'uppercase', letterSpacing: 0.4 },
      option: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        padding: '4px 6px', borderRadius: 4, border: 0, background: 'transparent',
        color: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer', width: '100%',
      },
      optionOn: { background: 'rgba(127,127,127,0.16)' },
      error: { fontSize: 11, color: '#e5534b', wordBreak: 'break-word' },
      empty: { fontSize: 11, opacity: 0.6, padding: '4px 6px' },
    }

    /** Find the display name of a provider/model pair in the catalog. */
    function describeRoute(groups, provider, model) {
      for (const group of groups) {
        if (group.id !== provider) continue
        for (const entry of group.models) {
          if (entry.id === model) return `${group.name || group.id} · ${entry.name || entry.id}`
        }
      }
      return `${provider}/${model}`
    }

    /** The advisor switch and its model picker. */
    function ConsultantRow(props) {
      const { remote, locked, reportFailure } = props
      const [config, setConfig] = React.useState({ enabled: true, provider: '', model: '' })
      const [groups, setGroups] = React.useState([])
      const [open, setOpen] = React.useState(false)
      const [pending, setPending] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [note, setNote] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            if (!remote || !remote.settings) throw new Error('remote.settings is missing')
            const described = await remote.settings.describe()
            if (!alive) return
            if (!described || !described.ok) {
              setNote(SETTINGS_ERROR + ((described && described.error && described.error.message) || 'describe'))
              return
            }
            const list = (described.value && described.value.namespaces) || []
            const entry = list.find((item) => item.ns === NS)
              || list.find((item) => typeof item.ns === 'string' && item.ns.endsWith('/' + NS))
              || list.find((item) => typeof item.ns === 'string' && item.ns.includes(NS))
            if (!entry) {
              setNote(TEXT.noNamespace)
              return
            }
            const value = entry.value || {}
            setConfig({
              enabled: value.enabled !== false,
              provider: typeof value.provider === 'string' ? value.provider : '',
              model: typeof value.model === 'string' ? value.model : '',
            })
          } catch (cause) {
            if (alive) setNote(SETTINGS_ERROR + (cause && cause.message ? cause.message : String(cause)))
          }
          try {
            const catalog = await remote.session.modelCatalog()
            if (!alive || !catalog || !catalog.ok) return
            setGroups((catalog.value && catalog.value.groups) || [])
          } catch { /* the picker falls back to the raw route */ }
        }
        void load()
        return () => { alive = false }
      }, [remote])

      if (config === null) return null

      const write = async (patch) => {
        setPending(true)
        setError(null)
        try {
          if (!remote || !remote.settings) throw new Error('remote.settings is missing')
          const response = await remote.settings.update(NS, patch, undefined)
          if (!response || !response.ok) {
            throw new Error((response && response.error && response.error.message) || 'settings write failed')
          }
          setConfig((current) => ({ ...(current || {}), ...patch }))
        } catch (cause) {
          const message = cause && cause.message ? cause.message : String(cause)
          setError(TEXT.failed + message)
          if (typeof reportFailure === 'function') reportFailure(TEXT.failed + message)
        } finally {
          setPending(false)
        }
      }

      const current = config.provider && config.model
        ? describeRoute(groups, config.provider, config.model)
        : TEXT.follow
      const busy = pending || Boolean(locked)

      const toggle = primitives && typeof primitives.Switch === 'function'
        ? h(primitives.Switch, {
            checked: config.enabled,
            disabled: busy,
            label: TEXT.label,
            onChange: (next) => { void write({ enabled: Boolean(next) }) },
          })
        : h('button', {
            type: 'button',
            disabled: busy,
            'aria-pressed': config.enabled,
            style: { ...styles.picker, minWidth: 44, justifyContent: 'center' },
            onClick: () => { void write({ enabled: !config.enabled }) },
          }, config.enabled ? 'ON' : 'OFF')

      const option = (title, selected, onPick) => h('button', {
        type: 'button',
        key: title,
        disabled: busy,
        style: { ...styles.option, ...(selected ? styles.optionOn : null) },
        onClick: onPick,
      }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title))

      const list = open
        ? h('div', { style: styles.list },
            option(TEXT.follow, !config.provider && !config.model, () => { void write({ provider: '', model: '' }); setOpen(false) }),
            groups.length === 0
              ? h('div', { style: styles.empty }, TEXT.empty)
              : groups.map((group) => h('div', { key: `group:${group.id}` },
                  h('div', { style: styles.group }, group.name || group.id),
                  (group.models || []).map((entry) => option(
                    `${group.name || group.id} · ${entry.name || entry.id}`,
                    config.provider === group.id && config.model === entry.id,
                    () => { void write({ provider: group.id, model: entry.id }); setOpen(false) },
                  )),
                )),
          )
        : null

      try {
        return h('div', { style: styles.wrap, title: TEXT.hint },
          h('div', { style: styles.row },
            h('div', { style: styles.left },
              h('span', { style: styles.label }, TEXT.label),
              h('button', {
                type: 'button',
                disabled: busy,
                style: styles.picker,
                title: TEXT.pick,
                onClick: () => { setOpen((value) => !value) },
              }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, current),
                h('span', { style: styles.caret }, open ? '▴' : '▾')),
            ),
            toggle,
          ),
          error ? h('div', { style: styles.error }, error) : null,
          !error && note ? h('div', { style: styles.empty }, note) : null,
          list,
        )
      } catch (cause) {
        return null
      }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.inject(['remote', 'remote.settings', 'remote.session'], (scope) => {
          scope.slots.inject('conversation.input.model.options', () => {
            return scope.slots.register(
              {
                name: 'conversation.input.model.options',
                id: 'consultant',
                inject: (sessionId) => ({ sessionId, remote: scope.remote }),
              },
              ConsultantRow,
            )
          })
        })
      },
    }
  },
})
