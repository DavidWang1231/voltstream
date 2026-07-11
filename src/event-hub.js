export class EventHub {
  constructor() {
    this.clients = new Set();
  }

  subscribe(response) {
    this.clients.add(response);
    response.write(': connected\n\n');
    return () => this.clients.delete(response);
  }

  publish(event, payload) {
    const message = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) client.write(message);
  }

  get size() {
    return this.clients.size;
  }
}
