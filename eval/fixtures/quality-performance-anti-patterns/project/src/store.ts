export interface Settings {
  readonly theme: string;
}

export interface Repository {
  findAll(options?: { readonly limit: number; readonly offset: number }): Promise<Array<unknown>>;
}

export declare const userRepository: Repository;
