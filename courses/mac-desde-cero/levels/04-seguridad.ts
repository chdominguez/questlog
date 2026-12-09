import type { Level } from "questie/authoring";

// Objectives: install updates; spot a phishing email (urgency, link plus password, odd sender) and check with the
// bank directly; use a different password for each site.

const level: Level = {
  id: "seguridad",
  order: 4,
  title: "Seguridad",
  boss: true,
  theory: [
    {
      title: "Actualizaciones",
      blocks: [
        {
          kind: "md",
          text: "Las actualizaciones arreglan fallos de seguridad. Instálalas cuando el Mac te avise.\n\nPara buscarlas tú: **Ajustes del Sistema › General › Actualización de software**.",
        },
      ],
    },
    {
      title: "Correos trampa",
      tip: "Ante la duda, entra tú en la app o la web del banco, nunca desde el enlace.",
      blocks: [
        {
          kind: "md",
          text: `Hay correos que se hacen pasar por tu banco, una empresa de paquetes o Apple para quitarte la contraseña. Suelen:

- Meter prisa: «tu cuenta se bloqueará hoy».
- Pedirte que pulses un enlace y escribas tu contraseña o tu tarjeta.
- Venir de una dirección rara.

Tu banco nunca te pide la contraseña por correo.`,
        },
      ],
    },
    {
      title: "Contraseñas",
      blocks: [
        {
          kind: "md",
          text: "Usa una contraseña distinta en cada sitio: si roban una, las demás siguen a salvo.\n\nSi Safari te ofrece una contraseña segura al registrarte, acéptala: la recuerda por ti.",
        },
      ],
    },
  ],
  challenges: [
    {
      id: "seguridad-sort",
      type: "sort",
      prompt: "¿Normal o sospechoso?",
      buckets: ["Normal", "Sospechoso"],
      items: [
        { text: "El Mac te avisa de una actualización", bucket: 0 },
        { text: "Safari te propone una contraseña segura al registrarte", bucket: 0 },
        { text: "Abres la app del banco para mirar un cargo", bucket: 0 },
        { text: "Un correo del banco te pide la contraseña", bucket: 1 },
        { text: "«Tu paquete está retenido: paga 1,99 € en este enlace»", bucket: 1 },
        { text: "Una web dice que tu Mac tiene virus y que llames a un teléfono", bucket: 1 },
      ],
      explain: "Lo normal lo empiezas tú o te llega del propio Mac. Pedir contraseñas, pagos por un enlace o una llamada urgente son trampas.",
    },
    {
      id: "seguridad-banco",
      type: "quiz",
      prompt: "Te llega un correo: «Su cuenta será bloqueada hoy. Pulse aquí y escriba su contraseña». Parece de tu banco. ¿Qué haces?",
      options: [
        "Lo borras y miras la app del banco.",
        "Pulsas el enlace para ver qué pasa.",
        "Contestas para preguntar si es verdad.",
        "Escribes la contraseña para no perder la cuenta.",
      ],
      answer: 0,
      explain: "La prisa y la contraseña son señales de trampa. Si te quedas con la duda, entra tú en la app del banco o llama al teléfono de siempre.",
    },
  ],
};

export default level;
