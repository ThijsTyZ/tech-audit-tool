export interface DataTableProps {
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
  readonly columns: ReadonlyArray<string>;
  readonly title: string;
  readonly emptyText: string;
  readonly pageSize: number;
  readonly isSortable: boolean;
  readonly isStriped: boolean;
  readonly hasFooter: boolean;
  readonly isCompact: boolean;
}

export function DataTable(props: DataTableProps): JSX.Element {
  return <table title={props.title}>{props.rows.length === 0 ? props.emptyText : null}</table>;
}
