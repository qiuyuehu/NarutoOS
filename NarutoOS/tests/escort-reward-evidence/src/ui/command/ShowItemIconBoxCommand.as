package ui.command
{
    public final class ShowItemIconBoxCommand
    {
        public var text:String;
        public var data:Array;

        public function ShowItemIconBoxCommand(title:String, data:Array)
        {
            this.text = title;
            this.data = data;
        }
    }
}
