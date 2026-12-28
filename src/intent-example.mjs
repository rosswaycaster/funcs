// The CLI and Trainer open the same editable starter.
const rows = (output, ...texts) => texts.map(input => ({ input, output }))
export const intentExample = {
  kind: 'intent',
  commands: [
    { id: 'mute', label: 'Mute Microphone' },
    { id: 'share', label: 'Start Screen Sharing' },
    { id: 'chat', label: 'Open Chat' }
  ],
  examples: [
    ...rows('mute', 'Mute my mic', 'Turn off my microphone', 'Silence me', 'Stop sending my audio'),
    ...rows('share', 'Share my screen', 'Show everyone my desktop', 'Present my display', 'Let them see my screen'),
    ...rows('chat', 'Show me the chat', 'Open the messages panel', 'Bring up meeting chat', 'Show conversation',
      'Show the sidebar', 'Pull up the sidebar'),
    ...rows(null, 'Unmute me', 'Stop sharing my screen', 'Close the chat', 'Turn on my camera')
  ],
  test: [
    ...rows('mute', 'Please mute my microphone', 'Switch my mic off'),
    ...rows('share', 'Start sharing my screen', 'Share my desktop'),
    ...rows('chat', 'Open the chat panel', 'Let me see the sidebar'),
    ...rows(null, 'Do not mute my microphone', 'End screen sharing', 'Leave this call')
  ]
}
