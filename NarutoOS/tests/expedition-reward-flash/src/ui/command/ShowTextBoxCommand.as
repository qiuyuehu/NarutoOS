package ui.command
{
    import fixture.NativeCommand;

    public final class ShowTextBoxCommand extends NativeCommand
    {
        public var text:String;

        public function ShowTextBoxCommand(text:String)
        {
            this.text = text;
        }
    }
}
