// Names shown on the consent page: Latin letters, digits and a little punctuation, no format or
// control characters, so a registration cannot imitate another client with lookalike characters.
const CLIENT_NAME = /^[\p{Script=Latin}\p{N} ._()\-:'&,+/]{1,100}$/u;

export function plainClientName(name: unknown): name is string {
  return typeof name === 'string' && name.normalize('NFKC') === name && CLIENT_NAME.test(name);
}
