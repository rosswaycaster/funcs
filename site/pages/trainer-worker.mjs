// A worker owns one trained model. Terminating it also cancels synchronous fitting.
import { configure } from '/dist/index.mjs'
import { prepareTask } from '/dist/train-task.mjs'
import { prepareIntent } from '/dist/train-intent.mjs'
import { trainTier } from '/dist/train.mjs'

let model
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'run') {
      const {fields, status, id, value} = await model.run(data.input)
      postMessage({ type: 'output', fields, status, id, value })
      return
    }
    const task = data.task.kind === 'intent' ? prepareIntent(data.task) : prepareTask(data.task, false, 'classic')
    configure({ backend: 'wasm', modelBaseUrl: data.modelBaseUrl })
    const predictions = {}
    model = await trainTier(task, data.tier, (stage, percent) => {
      postMessage({ type: 'progress', stage, percent })
    }, (row, fields) => { predictions[row] = fields })
    const { bytes, base, trained } = model
    postMessage({ type: 'ready', bytes, base, trained, predictions, schema: task.schema })
  } catch (error) {
    postMessage({ type: 'error', message: error.message })
  }
}
