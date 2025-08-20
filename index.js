// index.js
const qrcode = require('qrcode-terminal')
const express = require('express')
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js')
const { createClient } = require('@supabase/supabase-js')
const fs = require('fs')
const path = require('path')

// ===== Supabase =====
const supabase = createClient(
  'https://skgkaiinnkshqnayvgpd.supabase.co',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNrZ2thaWlubmtzaHFuYXl2Z3BkIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc1Mzg3ODE3MSwiZXhwIjoyMDY5NDU0MTcxfQ.eZp9yA0YKhYyKm5-syVY4KlSnpPjIgcI-axx-V-Sklk'
)

// ===== Limpieza lock de OneDrive (opcional) =====
const sessionPath = path.join(__dirname, '.wwebjs_auth', 'session', 'Default')
if (fs.existsSync(sessionPath)) {
  for (const f of fs.readdirSync(sessionPath)) {
    if (f.includes('Cookies-journal')) {
      try { fs.unlinkSync(path.join(sessionPath, f)) } catch {}
    }
  }
}

// ===== Helpers =====
const money = n => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' })
  .format(Number(n || 0))

const isHttpUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u)

// Resuelve “54911xxxxxxxx” -> chatId válido o null
async function resolveChatId(client, msisdn) {
  try {
    const idObj = await client.getNumberId(msisdn) // ej. '54911....'
    return idObj?._serialized || null
  } catch {
    return null
  }
}

// ===== WhatsApp =====
const client = new Client({ authStrategy: new LocalAuth() })
client.on('qr', qr => qrcode.generate(qr, { small: true }))
client.on('ready', () => {
  console.log('✅ BOT listo. Escuchando nuevos pedidos...')
  verificarNuevosPedidos()
  setInterval(verificarNuevosPedidos, 10000)
})
client.on('auth_failure', m => console.error('❌ Auth failure:', m))
client.on('disconnected', r => console.warn('⚠️ Desconectado:', r))
client.initialize()

// ===== Destinos =====
// Asegurate de usar números E164 SIN '+' y con país, ej: '54911XXXXXXXX'
const DEST_1_MSISDN = '5491172141967'
const DEST_2_MSISDN = '5491154999775' // dejar '' si no querés 2º destino

// ===== Polling =====
async function verificarNuevosPedidos() {
  const { data: rows, error } = await supabase
    .from('pedidos')
    .select('*')
    .eq('diseno_generado', false)
    .order('created_at', { ascending: true })
    .limit(10)

  if (error) { console.error('Supabase error:', error.message); return }
  if (!rows?.length) return

  for (const pedido of rows) {
    const d = pedido.detalle || {}
    const enc = d.encabezado || {}
    const m = d.medias || {}
    const p = d.pantos || {}
    const g = d.mangas || {}
    const pres = d.presupuesto || {}

    const totalVal = pedido.total ?? pres.total ?? 0
    const senaVal  = pedido.sena  ?? pres.sena  ?? Math.round(Number(totalVal) * 0.5)
    const restVal  = pedido.restante ?? pres.restante ?? Math.max(0, Number(totalVal) - Number(senaVal))

    const fmtCat = (nombre, cat) => {
      if (!cat || (!cat.cantidad && !cat.talle && !cat.color)) return ''
      const esp = cat.especificaciones || {}
      return `*${nombre}*
- Cantidad: ${cat.cantidad ?? '-'}
- Talle: ${cat.talle || '-'}
- Color base: ${cat.color || '-'}
- Caña: ${esp.cana || '-'}
- Puño: ${esp.puno || '-'}
- Delantero: ${esp.delantero || '-'}
- Trasero: ${esp.trasero || '-'}
- Nota: ${cat.nota || '-'}\n`
    }

    const nombreApellido = enc.nombreApellido || enc.nombre_apellido || '-'

    const texto =
`📢 *Nuevo pedido GIG*

🏟️ *Club:* ${enc.club || pedido.frase || '-'}
👤 *Nombre y apellido:* ${nombreApellido}
🪪 *DNI:* ${enc.dni || '-'}
📧 *Mail:* ${enc.email || '-'}
📞 *Tel:* ${enc.telefono || '-'}

${fmtCat('MEDIAS', m)}${fmtCat('PANTOS', p)}${fmtCat('MANGAS', g)}💰 *Totales*
- Total: ${money(totalVal)}
- Seña: ${money(senaVal)}
- Restante: ${money(restVal)}

🧠 *Resumen:* ${pedido.prompt || '-'}`

    // URLs (solo si son válidas)
    const escudoUrl = isHttpUrl(pedido.escudo_url) ? pedido.escudo_url : (isHttpUrl(d.escudo_url) ? d.escudo_url : null)
    const disenoUrl = isHttpUrl(pedido.diseno_url) ? pedido.diseno_url : (isHttpUrl(d.diseno_url) ? d.diseno_url : null)

    try {
      // Resolvemos chatIds reales (si el número no tiene WhatsApp => null)
      const toSend = []
      const id1 = await resolveChatId(client, DEST_1_MSISDN)
      if (id1) toSend.push(id1)

      if (DEST_2_MSISDN && DEST_2_MSISDN !== DEST_1_MSISDN) {
        const id2 = await resolveChatId(client, DEST_2_MSISDN)
        if (id2 && !toSend.includes(id2)) toSend.push(id2)
      }

      if (toSend.length === 0) {
        console.warn('⚠️ Ningún destino válido de WhatsApp (revisá los números).')
      }

      // Envío (texto + adjuntos si están)
      for (const chatId of toSend) {
        await client.sendMessage(chatId, texto)

        if (escudoUrl) {
          try {
            const media = await MessageMedia.fromUrl(escudoUrl)
            await client.sendMessage(chatId, media, { caption: 'Escudo' })
          } catch (e) {
            console.error('❌ Error enviando Escudo:', e?.message || e)
          }
        }

        if (disenoUrl) {
          try {
            const media2 = await MessageMedia.fromUrl(disenoUrl)
            await client.sendMessage(chatId, media2, { caption: 'Diseño' })
          } catch (e) {
            console.error('❌ Error enviando Diseño:', e?.message || e)
          }
        }
      }

      console.log(`✅ Pedido ${pedido.id} enviado: ${toSend.length} destino(s)`)

    } catch (e) {
      console.error('❌ Error enviando WhatsApp:', e?.message || e)
    } finally {
      // Pase lo que pase, marcamos como procesado para evitar loops
      await supabase.from('pedidos')
        .update({ diseno_generado: true })
        .eq('id', pedido.id)
    }
  }
}

// ===== API local (opcional) =====
const app = express()
app.use(express.json())

// POST /enviar  { numero, mensaje, mediaUrl?, extraMediaUrl? }
app.post('/enviar', async (req, res) => {
  try {
    const { numero, mensaje, mediaUrl, extraMediaUrl } = req.body
    if (!numero) return res.status(400).send({ ok: false, error: 'numero requerido' })

    const chatId = await resolveChatId(client, numero)
    if (!chatId) return res.status(400).send({ ok: false, error: 'numero sin whatsapp' })

    if (mensaje) await client.sendMessage(chatId, mensaje)
    if (isHttpUrl(mediaUrl)) {
      try {
        const media = await MessageMedia.fromUrl(mediaUrl)
        await client.sendMessage(chatId, media, { caption: 'Escudo' })
      } catch (e) {
        console.error('API mediaUrl error:', e?.message || e)
      }
    }
    if (isHttpUrl(extraMediaUrl)) {
      try {
        const media2 = await MessageMedia.fromUrl(extraMediaUrl)
        await client.sendMessage(chatId, media2, { caption: 'Diseño' })
      } catch (e) {
        console.error('API extraMediaUrl error:', e?.message || e)
      }
    }

    res.send({ ok: true })
  } catch (e) {
    console.error('API /enviar error:', e.message)
    res.status(500).send({ ok: false, error: e.message })
  }
})

const PORT = 3001
app.listen(PORT, () => console.log(`🟢 API BOT lista en http://localhost:${PORT}`))
