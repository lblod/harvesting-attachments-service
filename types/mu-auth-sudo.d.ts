// @lblod/mu-auth-sudo 0.6 ships no types: these are the parts lib/sparql.ts
// uses.
declare module '@lblod/mu-auth-sudo' {
  export type ConnectionOptions = {
    sparqlEndpoint?: string;
    mayRetry?: boolean;
  };

  // A SPARQL JSON result: the bindings of a SELECT, or the boolean of an ASK.
  export type SparqlResult = {
    boolean?: boolean;
    results?: {
      bindings?: Record<
        string,
        { type: string; value: string; datatype?: string; 'xml:lang'?: string }
      >[];
    };
  };

  export function querySudo(
    queryString: string,
    extraHeaders?: Record<string, string>,
    connectionOptions?: ConnectionOptions,
  ): Promise<SparqlResult | null>;

  export function updateSudo(
    queryString: string,
    extraHeaders?: Record<string, string>,
    connectionOptions?: ConnectionOptions,
  ): Promise<unknown>;
}
